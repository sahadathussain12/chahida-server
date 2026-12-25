# Chahida Server (চাহিদা — Backend)

Express + TypeScript API. Native MongoDB driver (no Mongoose).
Runs on seed/in-memory data when `MONGODB_URI` is empty.

## Run
```bash
npm install
cp .env.example .env   # fill yourself, never commit real values
npm run dev            # http://localhost:5000
```

## Routes
- `GET /api/products` · `POST /api/products`
- `PUT /api/products/:id` (edit) · `DELETE /api/products/:id`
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
- Google OAuth is not wired yet — needs `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.

## Demo coupons + delivery zones (demo only)
- Coupons: `WELCOME10` = 10% off, min order ৳500 · `FREEDEL` = free delivery, min order ৳1,000
- Zones: Dhaka ৳60 (free ≥ ৳2,000) · Chattogram ৳100 (free ≥ ৳3,000)
  · Sylhet/Moulvibazar ৳80 (free ≥ ৳2,500) · Other districts ৳120 (free ≥ ৳3,000)
- Admin add/delete needs an ADMIN login token (`Authorization: Bearer <token>`).

## Folders
- `src/routes/` — one file per resource
- `src/lib/` — mongodb singleton, store, automation dispatcher, agent
- `src/data/` — seed catalog + types
