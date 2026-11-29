const { query, tx } = require("./_lib/db");
const { route, send, fail, body } = require("./_lib/http");
const { priceUsd } = require("./_lib/prices");

const COLS = "id, type, asset_id, symbol, amount, price_usd, total_usd, status, method, reference, created_at";
const DEPOSIT_METHODS = ["card", "crypto"];
const WITHDRAW_METHODS = ["bank", "wire", "crypto"];
const MIN_USD = 10, MAX_USD = 100000;

// Loose destination check for the demo. A real integration must validate per network (checksums, memo/tag).
function validAddress(assetId, a) {
  if (!/^[A-Za-z0-9:_.-]{14,120}$/.test(a)) return false;
  if (assetId === "ethereum") return /^0x[a-fA-F0-9]{40}$/.test(a);
  if (assetId === "bitcoin") return /^(bc1[a-z0-9]{20,90}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(a);
  return true;
}
const fundsOff = (type) => process.env.ALLOW_TEST_DEPOSITS !== "true" ? (type === "deposit" ? "Deposits are not enabled." : "Withdrawals are not enabled.") : null;

module.exports = route(["GET", "POST"], { auth: true }, async (req, res, userId) => {
  if (req.method === "GET") {
    const r = await query(
      "SELECT " + COLS + " FROM transactions WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 500",
      [userId]
    );
    return send(res, 200, { transactions: r.rows });
  }

  const b = body(req);
  const type = String(b.type || "");
  const assetId = String(b.assetId || "").toLowerCase();
  const symbol = String(b.symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const value = Number(b.value);
  if (!["buy", "sell", "deposit", "withdraw"].includes(type)) return fail(res, 400, "Invalid transaction type.");
  if (!Number.isFinite(value) || value <= 0 || value > 1e9) return fail(res, 400, "Enter a valid amount.");

  if (type === "deposit" || type === "withdraw") {
    const off = fundsOff(type);
    if (off) return fail(res, 403, off);
    const isDeposit = type === "deposit";
    const method = String(b.method || "");
    if (!(isDeposit ? DEPOSIT_METHODS : WITHDRAW_METHODS).includes(method)) return fail(res, 400, "Choose a payment method.");
    const crypto = method === "crypto";

    // Cash (USD): value = dollars.
    if (!crypto) {
      if (value < MIN_USD || value > MAX_USD) return fail(res, 400, `${isDeposit ? "Deposits" : "Withdrawals"} must be between $${MIN_USD} and $${MAX_USD.toLocaleString("en-US")}.`);
      // Only a label and the last 4 characters are accepted and kept. Full card and account numbers must never reach this API.
      const label = String(b.label || "").replace(/[^A-Za-z0-9 .&'-]/g, "").trim().slice(0, 40);
      const last4 = String(b.last4 || "");
      if (label.length < 2 || !/^[A-Za-z0-9]{4}$/.test(last4)) return fail(res, 400, "Add your payment details.");
      const reference = `${label} \u2022\u2022\u2022\u2022 ${last4}`;
      let receipt;
      try {
        receipt = await tx(async (c) => {
          await c.query("SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE", [userId]);
          if (isDeposit) {
            await c.query("INSERT INTO balances (user_id, asset_id, symbol, amount) VALUES ($1,'usd','USD',$2) ON CONFLICT (user_id, asset_id) DO UPDATE SET amount = balances.amount + EXCLUDED.amount", [userId, value]);
          } else {
            const usd = Number((await c.query("SELECT amount FROM balances WHERE user_id=$1 AND asset_id='usd'", [userId])).rows[0]?.amount || 0);
            if (usd < value) throw Object.assign(new Error("Not enough USD balance."), { status: 400 });
            await c.query("UPDATE balances SET amount = GREATEST(amount - $2::numeric, 0) WHERE user_id=$1 AND asset_id='usd'", [userId, value]);
          }
          return (await c.query("INSERT INTO transactions (user_id, type, asset_id, symbol, amount, price_usd, total_usd, method, reference) VALUES ($1,$2,'usd','USD',$3,1,$3,$4,$5) RETURNING " + COLS, [userId, type, value, method, reference])).rows[0];
        });
      } catch (e) {
        if (e.status) return fail(res, e.status, e.message);
        throw e;
      }
      return send(res, 201, { ok: true, transaction: receipt });
    }

    // Crypto: value = units of the asset. Priced server-side, same guard as buy/sell.
    if (!assetId || assetId === "usd" || !symbol) return fail(res, 400, "Choose an asset.");
    const address = String(b.address || "").trim();
    if (!isDeposit && !validAddress(assetId, address)) return fail(res, 400, "That wallet address does not look valid for this network.");
    const price = await priceUsd(assetId);
    const expected = Number(b.expectedPrice);
    if (expected > 0 && Math.abs(price - expected) / expected > 0.015) return fail(res, 409, "The price moved. Review the updated quote and try again.");
    const total = value * price;
    if (total < MIN_USD || total > MAX_USD) return fail(res, 400, `${isDeposit ? "Deposits" : "Withdrawals"} must be worth between $${MIN_USD} and $${MAX_USD.toLocaleString("en-US")}.`);
    let receipt;
    try {
      receipt = await tx(async (c) => {
        await c.query("SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE", [userId]);
        if (isDeposit) {
          // Crypto deposits convert to USD on arrival: the coin is not kept, its dollar value is credited.
          await c.query("INSERT INTO balances (user_id, asset_id, symbol, amount) VALUES ($1,'usd','USD',$2) ON CONFLICT (user_id, asset_id) DO UPDATE SET amount = balances.amount + EXCLUDED.amount", [userId, total.toFixed(2)]);
        } else {
          const held = Number((await c.query("SELECT amount FROM balances WHERE user_id=$1 AND asset_id=$2", [userId, assetId])).rows[0]?.amount || 0);
          if (held < value) throw Object.assign(new Error(`You only hold ${held} ${symbol}.`), { status: 400 });
          await c.query("UPDATE balances SET amount = GREATEST(amount - $3::numeric, 0) WHERE user_id=$1 AND asset_id=$2", [userId, assetId, value]);
        }
        return (await c.query(
          "INSERT INTO transactions (user_id, type, asset_id, symbol, amount, price_usd, total_usd, method, reference) VALUES ($1,$2,$3,$4,$5,$6,$7,'crypto',$8) RETURNING " + COLS,
          [userId, type, assetId, symbol, value, price, total.toFixed(2), isDeposit ? null : address]
        )).rows[0];
      });
    } catch (e) {
      if (e.status) return fail(res, e.status, e.message);
      throw e;
    }
    return send(res, 201, { ok: true, transaction: receipt });
  }

  if (!assetId || !symbol) return fail(res, 400, "Choose an asset.");
  const price = await priceUsd(assetId); // server-side price, never trusted from the client

  // The quote the user reviewed is only a guide. If the market moved more than 1.5% since, ask them to review again.
  const expected = Number(b.expectedPrice);
  if (expected > 0 && Math.abs(price - expected) / expected > 0.015) {
    return fail(res, 409, "The price moved. Review the updated quote and try again.");
  }

  let receipt;
  try {
    receipt = await tx(async (c) => {
      // Lock this user's rows so two simultaneous trades cannot overspend.
      await c.query("SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE", [userId]);
      const usd = Number((await c.query("SELECT amount FROM balances WHERE user_id=$1 AND asset_id='usd'", [userId])).rows[0]?.amount || 0);
      const held = Number((await c.query("SELECT amount FROM balances WHERE user_id=$1 AND asset_id=$2", [userId, assetId])).rows[0]?.amount || 0);

      // buy: value = USD to spend. sell: value = units of the asset to sell.
      const units = type === "buy" ? value / price : value;
      const total = type === "buy" ? value : value * price;

      if (type === "buy" && usd < total) throw Object.assign(new Error("Not enough USD balance."), { status: 400 });
      if (type === "sell" && held < units) throw Object.assign(new Error(`You only hold ${held} ${symbol}.`), { status: 400 });

      const sign = type === "buy" ? 1 : -1;
      await c.query("UPDATE balances SET amount = amount - $2::numeric * $3::numeric WHERE user_id=$1 AND asset_id='usd'", [userId, sign, total]);
      await c.query(
        "INSERT INTO balances (user_id, asset_id, symbol, amount) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, asset_id) DO UPDATE SET amount = balances.amount + $5::numeric * $6::numeric",
        [userId, assetId, symbol, type === "buy" ? units : 0, sign, units]
      );
      return (await c.query(
        "INSERT INTO transactions (user_id, type, asset_id, symbol, amount, price_usd, total_usd) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING " + COLS,
        [userId, type, assetId, symbol, units, price, total.toFixed(2)]
      )).rows[0];
    });
  } catch (e) {
    if (e.status) return fail(res, e.status, e.message);
    throw e;
  }
  send(res, 201, { ok: true, transaction: receipt });
});
