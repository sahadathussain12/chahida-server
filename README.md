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
- `POST /api/agent` (Chahida Sahay assistant)
- `GET /api/notifications`
- `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/auth/me`
  (email/password, scrypt hashing, JWT signed with `JWT_SECRET`,
  roles `CUSTOMER` / `SELLER` / `ADMIN`)

## Demo admin (demo only)
- Email: `admin@chahida.local` · Password: `Admin1234`
- Seeded automatically for preview. **Change or remove before real launch**
  (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `.env`).
- Nobody can self-register as ADMIN; register role is CUSTOMER or SELLER only.
- Google OAuth is not wired yet — needs `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.

## Folders
- `src/routes/` — one file per resource
- `src/lib/` — mongodb singleton, store, automation dispatcher, agent
- `src/data/` — seed catalog + types
