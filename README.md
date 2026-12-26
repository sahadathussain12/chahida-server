# Chahida Server (চাহিদা — Backend)

Express + TypeScript API. Native MongoDB driver (no Mongoose).
Runs on seed/in-memory data when `MONGODB_URI` is empty.

## Run (প্রথমবার)
```bash
npm install
cp .env.example .env   # নিজে fill করো, আসল value কখনো commit/chat-এ নয়
npm run dev            # http://localhost:5000
```
`nodemon index.ts` দিয়ে হবে না — এটা TypeScript, `npm run dev`
(tsx watch) ব্যবহার করো। ঠিক আছে কিনা দেখতে: http://localhost:5000/health
— `"database": "mongodb"` মানে Atlas connect হয়েছে,
`"in-memory (preview)"` মানে `MONGODB_URI` খালি/ভুল।
Frontend আলাদা repo: **chahida-client** (port 3100)।

## Update নেওয়া (git pull)
Local file change থাকলে `git pull` abort হতে পারে
("Please commit your changes or stash them")। তখন:
```bash
git stash
git pull
npm install
npm run dev
```
তোমার `.env` মুছবে না — `.gitignore`-এ আছে, GitHub-এ যায় না।
`.env.example`-এ শুধু variable-এর **নাম** থাকে, কোনো secret value নেই।

## Routes
- `GET /api/products` · `POST /api/products` (SELLER own / ADMIN official)
- `PUT /api/products/:id` (edit) · `DELETE /api/products/:id`
  (SELLER only own products, ADMIN all; seed products belong to
  `chahida-official`)
- `GET /api/seller/products` · `GET /api/seller/stats`
  (SELLER own data, ADMIN marketplace-wide)
- `GET/POST /api/orders`
- `POST /api/webhooks/payment` (idempotent payment confirmation)
- `POST /api/agent` (Chahida Sahay chat assistant) — body `{ message, history?, orders? }`;
  talks conversationally in Bangla / Banglish / English and remembers the
  conversation. Set `AI_API_KEY` (+ optional `AI_BASE_URL`, `AI_MODEL`) for a
  real LLM (any OpenAI-compatible endpoint, e.g. Groq/OpenRouter); without a
  key the built-in rule-based brain answers. Order/warranty/payment answers
  always come from exact data, never the LLM.
- `GET /api/notifications`
- `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/auth/me`
- `GET /api/coupons` · `POST /api/coupons/validate` `{code, subtotal}`
  · `POST /api/coupons` (admin) · `DELETE /api/coupons/:code` (admin)
- `GET /api/zones` · `POST /api/zones` (admin) · `DELETE /api/zones/:id` (admin)
  (email/password, scrypt hashing, JWT signed with `JWT_SECRET`,
  roles `CUSTOMER` / `SELLER` / `ADMIN`)

## Demo admin (demo only)
- Email: `admin@chahida.local` · Password: `Admin1234`
- Seeded automatically for preview. **Change or remove before real launch**
  (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `.env`).
- Nobody can self-register as ADMIN; register role is CUSTOMER or SELLER only.
- Google login (OAuth redirect): `GET /api/auth/google` →
  `GET /api/auth/google/callback` (আর GIS-এর জন্য `POST /api/auth/google`)।
  চালু করতে নিজে বসাতে হবে (chat-এ নয়): server `.env`-এ `GOOGLE_CLIENT_ID`
  + `GOOGLE_CLIENT_SECRET` (+ দরকার হলে `GOOGLE_REDIRECT_URI`), client
  `.env.local`-এ `NEXT_PUBLIC_GOOGLE_CLIENT_ID`। Google Cloud OAuth Web
  client-এ Authorized JavaScript origin `http://localhost:3100` আর Authorized
  redirect URI `http://localhost:5000/api/auth/google/callback` (deploy হলে
  আসল domain দিয়ে একই path)। নতুন Google user = `CUSTOMER` role।

## Demo coupons + delivery zones (demo only)
- Coupons: `WELCOME10` = 10% off, min order ৳500 · `FREEDEL` = free delivery, min order ৳1,000
- Zones: Dhaka ৳60 (free ≥ ৳2,000) · Chattogram ৳100 (free ≥ ৳3,000)
  · Sylhet/Moulvibazar ৳80 (free ≥ ৳2,500) · Other districts ৳120 (free ≥ ৳3,000)
- Admin add/delete needs an ADMIN login token (`Authorization: Bearer <token>`).

## Folders
- `src/routes/` — one file per resource
- `src/lib/` — mongodb singleton, store, automation dispatcher, agent
- `src/data/` — seed catalog + types

## Security + scale basics
- Security headers on every response, `X-Request-Id` + one log line per
  request (no bodies/tokens logged), errors never leak stack traces.
- Rate limits per IP: global 600/min, auth 30/15min, agent 30/min
  (tunable via `RATE_LIMIT_*` in `.env`). In-memory counters — move to
  Redis when running multiple server instances.
- Strict CORS: only origins in `CLIENT_URL` (comma separated). JSON body
  limit 100kb. Set `TRUST_PROXY=true` only behind a trusted proxy
  (Vercel/Railway/nginx) so rate limiting sees the real user IP.
- Input validation on auth/products/orders/coupons/zones (types, lengths,
  no negative prices, BD phone format). Orders always start
  `PENDING`/`UNPAID` — clients cannot mark their own order paid.
- Seller/admin: product create/edit/delete with ownership checks.
- Admin-only: order list + status change
  (`PATCH /api/orders/:orderNumber/status`), coupon/zone add/delete.
- `GET /health` for uptime checks. Product list is cached in memory 60s
  (`Cache-Control` + `X-Cache` headers), cleared on any product change —
  5000 shoppers opening the shop together cause ~1 DB read per minute.
- MongoDB indexes auto-created on connect: `users.email` unique,
  `products.slug` unique + `category`, `orders.orderNumber` unique,
  `orders.idempotencyKey` unique (sparse), `coupons.code` unique.
