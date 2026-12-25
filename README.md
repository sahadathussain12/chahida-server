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

## Folders
- `src/routes/` — one file per resource
- `src/lib/` — mongodb singleton, store, automation dispatcher, agent
- `src/data/` — seed catalog + types
