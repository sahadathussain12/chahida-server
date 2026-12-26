# Chahida Server (চাহিদা — Backend)

Express + TypeScript API. Native MongoDB driver (no Mongoose).
Runs on seed/in-memory data in dev when `MONGODB_URI` is empty. In
production `MONGODB_URI` is required: if Mongo is unreachable the API
answers `503 DATABASE_UNAVAILABLE` and `/health` reports
`"database":"mongodb (unavailable)"` (with connect retry) — never a
silent in-memory fallback. `ALLOW_IN_MEMORY_DB=true` opts into a
throwaway preview only.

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
- `GET /api/seller/products` · `GET /api/seller/orders` · `GET /api/seller/stats`
  (SELLER own data, ADMIN marketplace-wide)
- `POST /api/orders` (guest or logged-in; logged-in orders link to the
  user; stock is checked + reduced atomically — `409 INSUFFICIENT_STOCK`
  when a line cannot be fulfilled, nothing is reserved/saved)
- `GET /api/orders/mine?page=1&limit=20` (login) — own orders, paginated
- `POST /api/orders/:orderNumber/cancel` (owner/admin) — cancels a
  PENDING/CONFIRMED order and restores stock exactly once
- `GET /api/orders?page=1&limit=50` (admin) · `GET /api/orders/track/:orderNumber`
- List endpoints accept `?page=&limit=` (limit max 100) and return
  `{ pagination: {page,limit,total,totalPages,hasNext,hasPrev}, total }`;
  analytics/seller-stats totals count ALL orders (no 100 cap)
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
- Email: `admin@chahida.local` · Password: `Admin1234` (local/dev demo only — never seeded in production)
- Seeded automatically for preview. **Change or remove before real launch**
  (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `.env`).
- Nobody can self-register as ADMIN; register role is CUSTOMER or SELLER only.
- Google login (GIS button): client Google-এর button দেখায়, ID token
  `POST /api/auth/google`-এ আসে, server audience (`GOOGLE_CLIENT_ID`)
  verify করে। চালু করতে নিজে বসাতে হবে (chat-এ নয়): server `.env`-এ
  `GOOGLE_CLIENT_ID`, client `.env.local`-এ একই ID
  `NEXT_PUBLIC_GOOGLE_CLIENT_ID` — **client secret লাগবে না**। Google Cloud
  OAuth Web client-এ Authorized JavaScript origin `http://localhost:3100`
  (+ deploy হলে client domain)। নতুন Google user = `CUSTOMER` role।
  (Redirect flow `GET /api/auth/google` → `/callback`-ও আছে; শুধু সেটার
  জন্য `GOOGLE_CLIENT_SECRET` + redirect URI লাগে।)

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
- Rate limits per IP: global 600/min, auth 30/15min (only register/login/
  google — `GET /api/auth/me` is exempt), agent 30/min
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

## Automation (n8n / Zapier / Airtable)
Order তৈরি (`order.created`) আর payment confirm (`payment.confirmed`) হলে
`src/lib/automation.ts` signed webhook পাঠায় (`x-webhook-secret` = HMAC)।
Env: `N8N_WEBHOOK_URL`, `ZAPIER_WEBHOOK_URL`, `WEBHOOK_SECRET`,
`AIRTABLE_API_KEY`, `AIRTABLE_BASE_ID` — খালি থাকলে SKIPPED, site চলবে।
- n8n/Zapier payload: `{ event, data, at }`; data-তে OrderNumber,
  CustomerName/Phone/**CustomerEmail**, TotalAmount, PaymentMethod/Status,
  OrderStatus, Items (প্রতিটার qty/price/**stock**/lowStock), LowStockItems,
  ItemCount — customer email আর low-stock alert-এর জন্য।
- Airtable: `Chahida_Orders` table-এ শুধু table-এর ৮টা field যায়
  (OrderNumber, CustomerName, CustomerPhone, TotalAmount, PaymentMethod,
  PaymentStatus, OrderStatus, TransactionID) — অজানা field পাঠালে Airtable
  পুরো record reject করে, তাই email/stock Airtable-এ যায় না।

## Order congratulations email
Order তৈরি হলেই customer-এর email-এ (checkout-এ email দিলে) Bangla+English
"Congratulations! Your order is confirmed" email যায় — order number, items,
total, payment, delivery address সহ। Payment PAID হলেও confirmation email যায়।
Transport একটা বসাও (`.env`-এ নিজে, chat-এ নয়): SMTP
(`SMTP_HOST/PORT/USER/PASS/FROM`, Gmail হলে app password) অথবা Resend
(`RESEND_API_KEY` + `EMAIL_FROM`)। কোনোটাই না থাকলে email SKIPPED log হয়,
site/order ঠিকমতোই চলবে — ভুয়া "sent" দেখানো হয় না।

## Deploy (Vercel) + analytics/notifications
Deploy order: আগে এই server, তারপর client, শেষে `CLIENT_URL` update।
1. Vercel-এ এই repo import — serverless entry `api/index.ts`
   (`export default app`) + `vercel.json` (সব route rewrite, maxDuration 60)
   ready; local-এ `npm run dev` আগের মতোই `app.listen` করে।
   Render/Railway হলেও চলবে: build `npm run build`, start `npm start`।
2. Env (নাম `.env.example`-এ, value নিজে Vercel-এর box-এ, chat-এ নয়):
   `MONGODB_URI`, `MONGODB_DB`, `JWT_SECRET` (লম্বা random), `CLIENT_URL`
   (client domain, একাধিক হলে comma), `TRUST_PROXY=true`,
   `GOOGLE_CLIENT_ID`, payment/automation/AI key গুলো যেগুলো ব্যবহার করবে।
   Demo admin বদলাও: `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`।
3. Deploy-এর পর `https://<server>/health` দেখো (`"database":"mongodb"`)।
4. Client deploy করে তার domain `CLIENT_URL`-এ বসিয়ে server redeploy।
- `GET /api/analytics` (ADMIN) — real order/revenue/product/user হিসাব।
- Notifications real: order হলে notification তৈরি, `PATCH /api/notifications/:id/read`।
- Test: `npm test` (build + smoke)।
