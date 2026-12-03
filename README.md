# Wallet Demo App (বিকাশ/নগদ-ধাঁচের পেমেন্ট-অর্ডার ডেমো)

Zero-dependency Node.js app. **This is not a licensed MFS** — it does not
hold or transfer real money through bKash/Nagad. Real mobile financial
services in Bangladesh require a Bangladesh Bank licence.

## How the money flow works here

1. A user registers and logs in (username or phone + password).
2. The user sends money manually (send-money) from bKash/Nagad to the
   owner's number shown in the app, then submits a deposit request with
   amount, sender number and TrxID.
3. The admin checks the request against the actual bKash/Nagad statement
   and approves or rejects it. Approval credits the in-app balance.
4. Users see their balance and full transaction history.

## Run locally

```bash
node server.js          # http://localhost:10000
```

Env: `PORT` (default 10000), `DATA_DIR` (default `./data`),
`ADMIN_USERNAME` (default `admin`), `ADMIN_PASSWORD` (seeds the first
admin account only — change it in the app right after first login).

## Future: real merchant gateway

When official merchant credentials from bKash/Nagad are available, plug
them into the gateway stub in `server.js` (`BKASH_*` / `NAGAD_*` env
vars) to add in-app checkout. Until then only the manual flow above is
offered, and the UI says so plainly.

## Hosting note (Render free plan)

The free plan has no persistent disk and sleeps when idle, so the JSON
data file resets on restart/redeploy. Use a paid plan with a disk
(DATA_DIR=/var/data) for durable data.
