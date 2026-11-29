# ETH On Chain

Static front end + Vercel serverless API (`/api`) + Postgres. No server to manage.

## Deploy on Vercel
1. **Create a Postgres database** (Neon, Supabase, or Postgres from the Vercel Marketplace).
   Copy the *pooled* connection string and run `db/schema.sql` in the provider's SQL editor.
   (Already ran an earlier version? Re-run it: it is safe to repeat. It adds `transactions.method` and `transactions.reference`, and allows the new `withdraw` type.)
2. **Push this folder to GitHub** and import the repo in Vercel (framework preset: *Other*, no build command).
3. **Add environment variables** (Project > Settings > Environment Variables), see `.env.example`:
   - `DATABASE_URL`: your connection string
   - `JWT_SECRET`: a long random string (`openssl rand -hex 32`)
   - `ALLOW_TEST_DEPOSITS`: `true` while testing, `false` in production (also switches demo withdrawals on or off)
4. Deploy. Vercel installs `package.json` dependencies and turns each file in `/api` into a function.

## Run locally
```
npm i -g vercel
npm install
cp .env.example .env.local   # fill in values
vercel dev
```
Opening the HTML files without a backend (plain static server) puts the dashboard in **Demo mode**
(data kept in your browser's localStorage, shown with a "Demo mode" badge).

## Pages
- `deposit.html`: add funds by card or crypto. Card collects name, number (Luhn-checked), expiry, CVV and billing postal code. Crypto shows a clearly fake `DEMO-` address and converts to USD at the live price on arrival. Method > details > review > receipt. Demo only. Accepts `?method=card&amount=500` or `?method=crypto&asset=ethereum`.
- `withdraw.html`: take funds out by bank transfer (holder, bank, routing, account), wire (beneficiary, bank, SWIFT/BIC, IBAN) or crypto (held coin plus destination address). Demo only: nothing is sent anywhere.
- Card and bank details are validated in the browser and never sent, stored or logged. The API only receives a label (card brand or bank name) and the last 4 characters, kept as `transactions.reference`. Do not change this without a PCI-compliant provider.
- Both need `ALLOW_TEST_DEPOSITS=true`; otherwise the pages say they are unavailable.
- `buy.html`, `sell.html`: checkout flow (asset > amount > review > receipt). Accept `?asset=bitcoin` (and `&amount=100` for buy) to pre-fill.
- `dashboard.html`, `dashboard-assets.html`, `dashboard-transactions.html`, `dashboard-watchlist.html`, `dashboard-settings.html`.

## API
| Route | Methods | Notes |
|---|---|---|
| `/api/auth/register` | POST | creates user + USD balance row, sets session cookie |
| `/api/auth/login` | POST | bcrypt check, 8 attempts / 15 min per email+IP |
| `/api/auth/logout` | POST | clears cookie |
| `/api/me` | GET, PATCH | profile, name and password change |
| `/api/portfolio` | GET | balances |
| `/api/transactions` | GET, POST | list / buy, sell, test deposit, test withdrawal (USD or crypto). Priced server-side, row-locked, rejects if the price moved >1.5% from the reviewed quote, returns a receipt |
| `/api/watchlist` | GET, POST, DELETE | |

## Before real users or real money
Trading here is a **ledger simulation**: no payments, custody or exchange connection. Moving real funds
needs a licensed payment/custody provider, KYC/AML, and legal review in your jurisdiction. Also add
email verification, password reset, and 2FA before launch.
