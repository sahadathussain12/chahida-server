// Phase 2 regression tests (F1/F2/F5/F6/F7/F8). In-memory server plus
// production-mode spawns for the Mongo-failure behaviour. No real secrets.
import { spawn } from "node:child_process";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
}
function makeReq(base) {
  return async (path, { method = "GET", token, body } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
}
const orderBody = (items, key, extra = {}) => ({
  customerName: "Phase Two",
  customerPhone: "01712345678",
  deliveryAddress: "Moulvibazar town",
  items,
  zone: "sylhet-moulvibazar",
  paymentMethod: "COD",
  idempotencyKey: key,
  ...extra,
});

// ── Main in-memory server ────────────────────────────────────────────────────
const BASE = "http://localhost:5171";
const req = makeReq(BASE);
const server = spawn("node", ["dist/index.js"], {
  env: { ...process.env, PORT: "5171", NODE_ENV: "development", MONGODB_URI: "" },
  stdio: "ignore",
});
try {
  await wait(1200);
  const seller = await req("/api/auth/register", { method: "POST", body: { name: "Seller One", email: "seller2@test.local", password: "password-s1", role: "SELLER" } });
  const cust = await req("/api/auth/register", { method: "POST", body: { name: "Customer One", email: "cust2@test.local", password: "password-c1" } });
  const other = await req("/api/auth/register", { method: "POST", body: { name: "Other One", email: "other2@test.local", password: "password-o1" } });
  const admin = await req("/api/auth/login", { method: "POST", body: { email: "admin@chahida.local", password: "Admin1234" } });
  check("setup users", seller.status === 201 && cust.status === 201 && admin.status === 200);

  const mkProduct = async (title, stock, price = 500) => {
    const r = await req("/api/products", { method: "POST", token: seller.data.token, body: { title, price, stock, category: "electronics", tags: ["phase2"] } });
    if (r.status !== 201) throw new Error(`create ${title}: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data.product;
  };
  const stockOf = async (id) => {
    const r = await req("/api/products");
    return r.data.products.find((p) => p.id === id)?.stock;
  };

  // F1: seller product is in the public API and the agent knows it.
  const widget = await mkProduct("Phase2 Widget XYZ", 2);
  const list = await req("/api/products");
  check("F1 seller product in products API", list.data.products.some((p) => p.id === widget.id && p.sellerId === seller.data.user.id));
  check("F1 products total present", list.data.total === list.data.products.length);
  const pagedProducts = await req("/api/products?page=2&limit=5");
  check("F8 products pagination", pagedProducts.data.products.length === 5 && pagedProducts.data.pagination.page === 2 && pagedProducts.data.pagination.total === list.data.total);
  const chat = await req("/api/agent", { method: "POST", body: { message: "Phase2 Widget XYZ ache?" } });
  check("F1 agent recommends DB/seller product", (chat.data.products || []).includes(widget.id), JSON.stringify(chat.data.products));

  // F2 + F5: guest order reserves stock, has no userId.
  const guest = await req("/api/orders", { method: "POST", body: orderBody([{ id: widget.id, qty: 1 }], "p2-guest-1") });
  check("F2 guest checkout still works", guest.status === 201 && !guest.data.order.userId);
  check("F5 stock reduced 2→1", (await stockOf(widget.id)) === 1);

  // F2: logged-in order is linked to the user.
  const mine1 = await req("/api/orders", { method: "POST", token: cust.data.token, body: orderBody([{ id: widget.id, qty: 1 }], "p2-cust-1") });
  check("F2 order linked to logged-in user", mine1.status === 201 && mine1.data.order.userId === cust.data.user.id);
  check("F5 stock reduced 1→0", (await stockOf(widget.id)) === 0);

  // F5: oversell rejected with 409, nothing saved.
  const over = await req("/api/orders", { method: "POST", body: orderBody([{ id: widget.id, qty: 1 }], "p2-over-1") });
  check("F5 oversell → 409 INSUFFICIENT_STOCK", over.status === 409 && over.data.code === "INSUFFICIENT_STOCK" && over.data.available === 0, `status=${over.status}`);

  // F5: concurrent race for the last unit — exactly one wins.
  const race = await mkProduct("Phase2 Race Item", 1);
  const [r1, r2] = await Promise.all([
    req("/api/orders", { method: "POST", body: orderBody([{ id: race.id, qty: 1 }], "p2-race-1") }),
    req("/api/orders", { method: "POST", body: orderBody([{ id: race.id, qty: 1 }], "p2-race-2") }),
  ]);
  check("F5 concurrent last-unit race: one 201, one 409",
    [r1.status, r2.status].sort().join() === "201,409", `${r1.status}/${r2.status}`);
  check("F5 race stock ends at 0, never negative", (await stockOf(race.id)) === 0);

  // F5: idempotent retry reserves nothing twice.
  const bulk = await mkProduct("Phase2 Bulk Item", 5);
  const b1 = await req("/api/orders", { method: "POST", token: cust.data.token, body: orderBody([{ id: bulk.id, qty: 2 }], "p2-bulk-1") });
  const bDup = await req("/api/orders", { method: "POST", token: cust.data.token, body: orderBody([{ id: bulk.id, qty: 2 }], "p2-bulk-1") });
  check("F5 duplicate retry returns original, stock 5→3 once",
    bDup.data.duplicate === true && bDup.data.order.orderNumber === b1.data.order.orderNumber && (await stockOf(bulk.id)) === 3);

  // F5 multi-item: one bad line reserves nothing for the good line.
  const multi = await req("/api/orders", { method: "POST", body: orderBody([{ id: bulk.id, qty: 1 }, { id: widget.id, qty: 1 }], "p2-multi-1") });
  check("F5 multi-item failure rolls back", multi.status === 409 && (await stockOf(bulk.id)) === 3);

  // F2: /mine is auth-only, own orders only, paginated with totals.
  check("F2 /mine requires login", (await req("/api/orders/mine")).status === 401);
  const mine = await req("/api/orders/mine?limit=1&page=1", { token: cust.data.token });
  check("F2 /mine returns own orders paginated",
    mine.status === 200 && mine.data.orders.length === 1 && mine.data.pagination.total === 2 &&
    mine.data.pagination.totalPages === 2 && mine.data.pagination.hasNext === true &&
    mine.data.orders.every((o) => o.userId === cust.data.user.id),
    JSON.stringify(mine.data.pagination));
  const minePage2 = await req("/api/orders/mine?limit=1&page=2", { token: cust.data.token });
  check("F2 /mine page 2 is the other order",
    minePage2.data.orders.length === 1 && minePage2.data.orders[0].orderNumber !== mine.data.orders[0].orderNumber);
  const othersMine = await req("/api/orders/mine", { token: other.data.token });
  check("F2 /mine never leaks guest/other orders", othersMine.data.pagination.total === 0);

  // F5: customer cancel restores stock exactly once; stranger gets 404.
  const stranger = await req(`/api/orders/${b1.data.order.orderNumber}/cancel`, { method: "POST", token: other.data.token });
  check("F5 stranger cannot cancel (404)", stranger.status === 404);
  const cancel = await req(`/api/orders/${b1.data.order.orderNumber}/cancel`, { method: "POST", token: cust.data.token });
  check("F5 owner cancel restores stock 3→5",
    cancel.status === 200 && cancel.data.order.orderStatus === "CANCELLED" && (await stockOf(bulk.id)) === 5);
  const cancelAgain = await req(`/api/orders/${b1.data.order.orderNumber}/cancel`, { method: "POST", token: cust.data.token });
  check("F5 second cancel idempotent, no double restore",
    cancelAgain.data.alreadyCancelled === true && (await stockOf(bulk.id)) === 5);

  // F5: admin status cancel also restores once.
  const adm = await req("/api/orders", { method: "POST", body: orderBody([{ id: bulk.id, qty: 2 }], "p2-admin-1") });
  await req(`/api/orders/${adm.data.order.orderNumber}/status`, { method: "PATCH", token: admin.data.token, body: { orderStatus: "CANCELLED" } });
  const afterAdminCancel = await stockOf(bulk.id);
  await req(`/api/orders/${adm.data.order.orderNumber}/status`, { method: "PATCH", token: admin.data.token, body: { orderStatus: "CANCELLED" } });
  check("F5 admin cancel restores once (5→3→5→5)", afterAdminCancel === 5 && (await stockOf(bulk.id)) === 5);

  // F8: >100 orders — totals, tracking and pagination stay correct.
  const many = await mkProduct("Phase2 Many Item", 500, 100);
  let firstMany = null;
  for (let i = 0; i < 105; i++) {
    const r = await req("/api/orders", { method: "POST", body: orderBody([{ id: many.id, qty: 1 }], `p2-many-${i}`) });
    if (r.status !== 201) throw new Error(`bulk order ${i}: ${r.status}`);
    if (!firstMany) firstMany = r.data.order.orderNumber;
  }
  const adminPage = await req("/api/orders?page=2&limit=100", { token: admin.data.token });
  check("F8 admin orders paginate past 100 with total",
    adminPage.data.pagination.total >= 110 && adminPage.data.orders.length >= 10,
    `total=${adminPage.data.pagination.total} page2=${adminPage.data.orders.length}`);
  const tracked = await req(`/api/orders/track/${firstMany}`);
  check("F8 tracking finds order older than 100", tracked.status === 200 && tracked.data.orderNumber === firstMany);
  const analytics = await req("/api/analytics?limit=5", { token: admin.data.token });
  check("F8 analytics counts ALL orders + paginated recent",
    analytics.data.analytics.orderCount === adminPage.data.pagination.total &&
    analytics.data.recentOrders.length === 5 && analytics.data.pagination.total === adminPage.data.pagination.total,
    `orderCount=${analytics.data.analytics.orderCount}`);
  const stats = await req("/api/seller/stats?limit=5", { token: seller.data.token });
  check("F8 seller stats count past 100 + paginated recent",
    stats.data.stats.orderCount >= 105 && stats.data.recentOrders.length === 5 && stats.data.pagination.total >= 110,
    `sellerOrders=${stats.data.stats.orderCount} total=${stats.data.pagination.total}`);
  const sellerOrders = await req("/api/seller/orders?page=2&limit=100", { token: seller.data.token });
  check("F8 seller orders paginate", sellerOrders.data.orders.length >= 10 && sellerOrders.data.pagination.hasPrev === true);
} finally {
  server.kill();
}

// ── F6: strict auth limit on credential routes only, never /me ──────────────
{
  const base = "http://localhost:5172";
  const r = makeReq(base);
  const proc = spawn("node", ["dist/index.js"], {
    env: { ...process.env, PORT: "5172", NODE_ENV: "development", MONGODB_URI: "", RATE_LIMIT_AUTH_PER_15MIN: "3" },
    stdio: "ignore",
  });
  try {
    await wait(1200);
    const reg = await r("/api/auth/register", { method: "POST", body: { name: "Limit User", email: "limit@test.local", password: "password-l1" } }); // auth #1
    await r("/api/auth/login", { method: "POST", body: { email: "limit@test.local", password: "password-l1" } }); // #2
    await r("/api/auth/login", { method: "POST", body: { email: "limit@test.local", password: "wrong-pass" } }); // #3
    const blocked = await r("/api/auth/login", { method: "POST", body: { email: "limit@test.local", password: "password-l1" } }); // #4 → 429
    check("F6 login rate-limited after budget", blocked.status === 429, `status=${blocked.status}`);
    let meOk = 0;
    for (let i = 0; i < 10; i++)
      if ((await r("/api/auth/me", { token: reg.data.token })).status === 200) meOk++;
    check("F6 /me unaffected by auth limit", meOk === 10, `meOk=${meOk}/10`);
  } finally {
    proc.kill();
  }
}

// ── F7: production Mongo failure is an error, health tells the truth ────────
async function spawnAndProbe(env, port, paths) {
  const proc = spawn("node", ["dist/index.js"], {
    env: { ...process.env, PORT: String(port), NODE_ENV: "production", ...env },
    stdio: "ignore",
  });
  try {
    await wait(1500);
    const out = {};
    for (const path of paths) {
      try {
        const res = await fetch(`http://localhost:${port}${path}`);
        out[path] = { status: res.status, data: await res.json().catch(() => ({})) };
      } catch {
        out[path] = { status: 0, data: {} };
      }
    }
    return out;
  } finally {
    proc.kill();
  }
}
const JWT = "prod-test-secret-at-least-32-characters!";
{
  // Unreachable Mongo (connection refused) in production.
  const out = await spawnAndProbe(
    { JWT_SECRET: JWT, MONGODB_URI: "mongodb://127.0.0.1:1/chahida", MONGODB_CONNECT_ATTEMPTS: "2", MONGODB_SERVER_SELECTION_TIMEOUT_MS: "500", MONGODB_RETRY_COOLDOWN_MS: "100" },
    5173,
    ["/health", "/api/products"],
  );
  check("F7 health 503 + unavailable when Mongo down",
    out["/health"].status === 503 && out["/health"].data.ok === false && out["/health"].data.databaseMode === "unavailable",
    JSON.stringify(out["/health"].data));
  check("F7 API 503 DATABASE_UNAVAILABLE, no silent in-memory",
    out["/api/products"].status === 503 && out["/api/products"].data.code === "DATABASE_UNAVAILABLE");
  check("F7 connect retried (attempts ≥ 2)", (out["/health"].data.connectAttempts || 0) >= 2,
    `attempts=${out["/health"].data.connectAttempts}`);
}
{
  // Production with no MONGODB_URI at all: error, not silent preview.
  const out = await spawnAndProbe({ JWT_SECRET: JWT, MONGODB_URI: "", ALLOW_IN_MEMORY_DB: "" }, 5174, ["/health", "/api/products"]);
  check("F7 production without MONGODB_URI → health 503", out["/health"].status === 503 && out["/health"].data.ok === false);
  check("F7 production without MONGODB_URI → API 503", out["/api/products"].status === 503);
}
{
  // Explicit preview opt-in still works and says so honestly.
  const out = await spawnAndProbe({ JWT_SECRET: JWT, MONGODB_URI: "", ALLOW_IN_MEMORY_DB: "true" }, 5175, ["/health"]);
  check("F7 ALLOW_IN_MEMORY_DB preview health ok + labelled",
    out["/health"].status === 200 && /in-memory/.test(out["/health"].data.database));
}

console.log(failures ? `PHASE2 FAIL (${failures})` : "PHASE2 PASS");
process.exit(failures ? 1 : 0);
