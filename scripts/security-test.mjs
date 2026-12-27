// Phase 1 security regression tests (S1-S7). In-memory server, no real secrets.
import { spawn } from "node:child_process";
import crypto from "node:crypto";

process.env.JWT_SECRET = "test-only-jwt-secret-at-least-32-chars-long";
process.env.MONGODB_URI = "";
const BASE = "http://localhost:5056";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
}
async function req(path, { method = "GET", token, body, headers = {} } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
function stripeSig(payload, secret, t = Math.floor(Date.now() / 1000)) {
  const v1 = crypto.createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

const server = spawn("node", ["dist/index.js"], {
  env: { ...process.env, PORT: "5056", NODE_ENV: "development", MONGODB_URI: "",
    JWT_SECRET: process.env.JWT_SECRET, STRIPE_WEBHOOK_SECRET: "whsec_test_only" },
  stdio: "ignore",
});
try {
  await wait(1200);
  // Users
  const a = await req("/api/auth/register", { method: "POST", body: { name: "User A", email: "a@test.local", password: "password-a1" } });
  const b = await req("/api/auth/register", { method: "POST", body: { name: "User B", email: "b@test.local", password: "password-b1" } });
  const admin = await req("/api/auth/login", { method: "POST", body: { email: "admin@chahida.local", password: "Admin1234" } });
  check("setup users", a.status === 201 && b.status === 201 && admin.status === 200);

  // S2 + S6: fake client price/total/orderNumber must be ignored.
  const orderBody = {
    orderNumber: "CHD-HACKED", customerName: "User A", customerPhone: "01712345678",
    customerEmail: "a@test.local", deliveryAddress: "Moulvibazar town",
    items: [{ id: "earbuds-pro", title: "Fake", qty: 5, price: 0, warrantyMonths: 99 }],
    totalAmount: 1, shippingFee: 0, discountAmount: 9999,
    couponCode: "WELCOME10", zone: "sylhet-moulvibazar", paymentMethod: "COD",
    paymentStatus: "PAID", idempotencyKey: "sec-test-order-1",
  };
  const o1 = await req("/api/orders", { method: "POST", token: a.data.token, body: orderBody });
  const ord = o1.data.order || {};
  check("S6 server order number", o1.status === 201 && ord.orderNumber && ord.orderNumber !== "CHD-HACKED", ord.orderNumber);
  check("S2 server pricing 5x1490-745+0=6705", ord.totalAmount === 6705 && ord.items?.[0]?.price === 1490, `total=${ord.totalAmount}`);
  check("S2 order starts UNPAID", ord.paymentStatus === "UNPAID");
  const dup = await req("/api/orders", { method: "POST", token: a.data.token, body: orderBody });
  check("S6 idempotency returns same order", dup.data.order?.orderNumber === ord.orderNumber && dup.data.duplicate === true);
  const o2 = await req("/api/orders", { method: "POST", body: { ...orderBody, idempotencyKey: "sec-test-order-2", couponCode: undefined, items: [{ id: "earbuds-pro", qty: 1 }] } });
  check("S6 second order gets new number, first intact",
    o2.data.order?.orderNumber !== ord.orderNumber &&
    (await req(`/api/orders/track/${ord.orderNumber}`)).data.totalAmount === 6705);
  const adminOrder = await req("/api/orders", { method: "POST", token: admin.data.token, body: { ...orderBody, idempotencyKey: "admin-order-1" } });
  check("admin cannot place order (403)", adminOrder.status === 403 && adminOrder.data.code === "ADMIN_CANNOT_ORDER", `status=${adminOrder.status}`);
  check("S2 unknown product rejected", (await req("/api/orders", { method: "POST", body: { ...orderBody, idempotencyKey: "x1", items: [{ id: "nope", qty: 1 }] } })).status === 400);
  check("S2 unknown coupon rejected", (await req("/api/orders", { method: "POST", body: { ...orderBody, idempotencyKey: "x2", couponCode: "NOPE99" } })).status === 400);
  check("S2 unknown zone rejected", (await req("/api/orders", { method: "POST", body: { ...orderBody, idempotencyKey: "x3", zone: "atlantis" } })).status === 400);

  // S1: public simulated webhook must not mark PAID.
  const sim = await req("/api/webhooks/payment", { method: "POST", body: { orderNumber: ord.orderNumber } });
  check("S1 simulated webhook removed", sim.status === 404 || sim.status === 410, `status=${sim.status}`);
  check("S1 order still UNPAID", (await req(`/api/orders/track/${ord.orderNumber}`)).data.paymentStatus === "UNPAID");

  // S5: notifications need login and are owner/admin scoped.
  check("S5 notifications require login", (await req("/api/notifications")).status === 401);
  const aNotifs = await req("/api/notifications", { token: a.data.token });
  const adminNotifs = await req("/api/notifications", { token: admin.data.token });
  const adminAlert = (adminNotifs.data.notifications || []).find((n) => n.body?.includes(ord.orderNumber));
  check("S5 admin sees order alert", !!adminAlert);
  check("S5 customer does not see admin alert",
    !(aNotifs.data.notifications || []).some((n) => n.body?.includes(ord.orderNumber)));
  if (adminAlert) {
    const steal = await req(`/api/notifications/${adminAlert.id}/read`, { method: "PATCH", token: b.data.token });
    check("S5 other user cannot mark admin alert read", steal.status === 404);
  }

  // S4: Stripe webhook strictness.
  const evt = (amount, id) => JSON.stringify({ id, type: "checkout.session.completed",
    data: { object: { id: "cs_test", payment_status: "paid", status: "complete",
      amount_total: amount, currency: "bdt", payment_intent: "pi_test",
      metadata: { orderNumber: o2.data.order.orderNumber } } } });
  const noSig = await req("/api/webhooks/stripe", { method: "POST", body: evt(149000 + 8000, "evt_nosig") });
  check("S4 unsigned webhook rejected", noSig.status === 400);
  const wrongAmt = evt(100, "evt_wrong");
  await req("/api/webhooks/stripe", { method: "POST", body: wrongAmt, headers: { "stripe-signature": stripeSig(wrongAmt, "whsec_test_only") } });
  check("S4 amount mismatch stays UNPAID",
    (await req(`/api/orders/track/${o2.data.order.orderNumber}`)).data.paymentStatus === "UNPAID");
  const old = evt(157000, "evt_old");
  const oldRes = await req("/api/webhooks/stripe", { method: "POST", body: old,
    headers: { "stripe-signature": stripeSig(old, "whsec_test_only", Math.floor(Date.now() / 1000) - 3600) } });
  check("S4 stale timestamp rejected", oldRes.status === 400);
  const good = evt(157000, "evt_good"); // 1490 + 80 delivery, in paisa
  const goodRes = await req("/api/webhooks/stripe", { method: "POST", body: good,
    headers: { "stripe-signature": stripeSig(good, "whsec_test_only") } });
  check("S4 verified webhook marks PAID", goodRes.status === 200 &&
    (await req(`/api/orders/track/${o2.data.order.orderNumber}`)).data.paymentStatus === "PAID");

  // S3: token signed with the old dev fallback secret must not work.
  const b64 = (s) => Buffer.from(s).toString("base64url");
  const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64(JSON.stringify({ sub: "user-admin-demo", email: "admin@chahida.local", name: "x", role: "ADMIN",
    iat: 1, exp: Math.floor(Date.now() / 1000) + 3600 }));
  const forged = `${h}.${p}.${crypto.createHmac("sha256", "chahida-dev-only-secret-change-me").update(`${h}.${p}`).digest("base64url")}`;
  check("S3 fallback-secret token rejected", (await req("/api/orders", { token: forged })).status === 401);
} finally { server.kill(); }

// S3 production: refuse to start without JWT_SECRET; no default admin.
async function spawnProd(env, port) {
  const proc = spawn("node", ["dist/index.js"], { env: { ...process.env, PORT: String(port),
    NODE_ENV: "production", MONGODB_URI: "", ALLOW_IN_MEMORY_DB: "true", ...env }, stdio: "ignore" });
  await wait(1500);
  let up = false;
  try { up = (await fetch(`http://localhost:${port}/health`)).ok; } catch {}
  let loginStatus = 0;
  if (up) {
    const r = await fetch(`http://localhost:${port}/api/auth/login`, { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@chahida.local", password: "Admin1234" }) });
    loginStatus = r.status;
  }
  proc.kill();
  return { up, loginStatus };
}
const noSecret = await spawnProd({ JWT_SECRET: "" }, 5057);
check("S3 production refuses start without JWT_SECRET", !noSecret.up);
const prod = await spawnProd({ JWT_SECRET: "prod-test-secret-at-least-32-characters!" }, 5058);
check("S3 production starts with JWT_SECRET", prod.up);
check("S3 no default admin in production", prod.loginStatus === 401, `login=${prod.loginStatus}`);

// S4: webhook rejected when secret missing (production server has none set).
{
  const proc = spawn("node", ["dist/index.js"], { env: { ...process.env, PORT: "5059",
    NODE_ENV: "production", MONGODB_URI: "", ALLOW_IN_MEMORY_DB: "true", JWT_SECRET: "prod-test-secret-at-least-32-characters!",
    STRIPE_WEBHOOK_SECRET: "" }, stdio: "ignore" });
  await wait(1500);
  const r = await fetch("http://localhost:5059/api/webhooks/stripe", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: "{}" });
  check("S4 webhook rejected without secret", r.status === 503 || r.status === 400, `status=${r.status}`);
  proc.kill();
}

// S7: linking Google to an unverified email account kills old password+tokens.
{
  const store = await import("../dist/lib/store.js");
  const authLib = await import("../dist/lib/auth.js");
  const authRoute = await import("../dist/routes/auth.js");
  const user = await store.createUser({ id: "user-s7", name: "S7 User", email: "s7@test.local",
    passwordHash: authLib.hashPassword("old-password1"), role: "CUSTOMER",
    emailVerified: false, tokenVersion: 0, createdAt: new Date().toISOString() });
  const oldToken = authLib.signToken(user);
  const linked = await authRoute.loginWithGoogleProfile({ sub: "google-sub-1", email: "s7@test.local", name: "S7 User" });
  check("S7 google linked", linked?.googleId === "google-sub-1" && linked?.emailVerified === true);
  check("S7 old password invalidated", !authLib.verifyPassword("old-password1", linked.passwordHash));
  const payload = authLib.verifyToken(oldToken);
  check("S7 old token invalidated (tokenVersion bumped)",
    !!payload && (payload.tv ?? 0) !== (linked.tokenVersion ?? 0));
}

console.log(failures ? `SECURITY FAIL (${failures})` : "SECURITY PASS");
process.exit(failures ? 1 : 0);
