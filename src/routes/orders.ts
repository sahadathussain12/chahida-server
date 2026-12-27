import { Router } from "express";
import crypto from "crypto";
import { Order, priceOf } from "../data/products";
import { deliveryCharge, validateCoupon } from "../data/commerce";
import {
  createOrderServer,
  findCoupon,
  getOrderServer,
  getProductById,
  InsufficientStockError,
  listOrdersServer,
  listZones,
  updateOrderStatusServer,
  createNotification,
} from "../lib/store";
import { parsePagination } from "../lib/pagination";
import { cacheClear } from "../lib/cache";
import { dispatchAutomation, getSyncLogs } from "../lib/automation";
import { sendOrderEmail } from "../lib/email";
import { optionalAuth, requireAdmin, requireAuth } from "./auth";
import {
  badRequest,
  cleanEmail,
  cleanInt,
  cleanPhone,
  cleanString,
} from "../middleware/validate";

// Orders — creating an order is public (checkout), but listing all orders
// and changing order status are ADMIN-only (customer names/phones inside).
const router = Router();

const PAYMENT_METHODS = new Set(["STRIPE", "CARD", "COD"]);
const ORDER_STATUSES = new Set(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "CANCELLED"]);
const PAYMENT_STATUSES = new Set(["UNPAID", "PAID", "FAILED", "REFUNDED"]);

// GET /api/orders/track/:orderNumber — public tracking, status only
// (no customer name/phone/address leaks to whoever has the number).
router.get("/track/:orderNumber", async (req, res) => {
  // Direct lookup — tracking must work for orders older than any page (F8).
  const o: any = await getOrderServer(req.params.orderNumber);
  if (!o) return res.status(404).json({ error: "Order not found" });
  res.json({
    orderNumber: o.orderNumber,
    orderStatus: o.orderStatus,
    paymentStatus: o.paymentStatus,
    paymentMethod: o.paymentMethod,
    totalAmount: o.totalAmount,
    itemCount: Array.isArray(o.items) ? o.items.reduce((a: number, i: any) => a + (i.qty || 1), 0) : 0,
    createdAt: o.createdAt,
  });
});

// GET /api/orders/mine?page=1&limit=20 — F2: the logged-in customer's own
// orders (linked at checkout via optionalAuth), newest first, paginated.
// Guest orders (no userId) never appear here. Shape:
// { orders: Order[], pagination: {page,limit,total,totalPages,hasNext,hasPrev}, total }
router.get("/mine", requireAuth, async (req, res) => {
  const page = parsePagination(req.query as Record<string, unknown>, 20, 100);
  const { orders, pagination } = await listOrdersServer(page, { userId: req.userId });
  res.json({ orders, pagination, total: pagination.total });
});

// GET /api/orders?page=1&limit=50 (admin) — paginated, with total (F8).
router.get("/", requireAdmin, async (req, res) => {
  const page = parsePagination(req.query as Record<string, unknown>, 50, 100);
  const status =
    typeof req.query.status === "string" && ORDER_STATUSES.has(req.query.status)
      ? req.query.status
      : undefined;
  const { orders, pagination } = await listOrdersServer(page, { orderStatus: status });
  res.json({ orders, pagination, total: pagination.total, syncLogs: getSyncLogs() });
});

// POST /api/orders — S2/S6: the client sends only product IDs + quantities,
// coupon code and zone ID. Prices, discount, delivery fee, total and the
// order number are all computed/generated on the server from stored data;
// any price/total/orderNumber in the request body is ignored.
router.post("/", optionalAuth, async (req, res) => {
  // Admin runs the shop — admin accounts cannot place orders.
  if (req.userRole === "ADMIN")
    return res.status(403).json({ error: "Admin accounts cannot place orders", code: "ADMIN_CANNOT_ORDER" });
  const body = req.body || {};
  const customerName = cleanString(body.customerName, 2, 100);
  const customerPhone = cleanPhone(body.customerPhone);
  const deliveryAddress = cleanString(body.deliveryAddress, 5, 500);
  const paymentMethod = cleanString(body.paymentMethod, 2, 20)?.toUpperCase();
  const idempotencyKey =
    cleanString(body.idempotencyKey, 8, 128) || `srv-${crypto.randomUUID()}`;

  if (!customerName) return badRequest(res, "Customer name is required (2-100 characters)");
  if (!customerPhone) return badRequest(res, "Valid Bangladeshi mobile number is required");
  if (!deliveryAddress) return badRequest(res, "Delivery address is required");
  if (!paymentMethod || !PAYMENT_METHODS.has(paymentMethod))
    return badRequest(res, "Unknown payment method");
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50)
    return badRequest(res, "Order must have 1-50 items");

  // Merge duplicate product lines, then price from stored products only.
  const qtyById = new Map<string, number>();
  for (const raw of body.items) {
    const id = cleanString(raw?.id, 1, 100);
    const qty = cleanInt(raw?.qty, 1, 100);
    if (!id || qty === null) return badRequest(res, "Invalid order item");
    qtyById.set(id, (qtyById.get(id) || 0) + qty);
  }
  const items: Order["items"] = [];
  let subtotal = 0;
  for (const [id, qty] of qtyById) {
    const product = await getProductById(id);
    if (!product) return badRequest(res, `Unknown product: ${id}`);
    const price = priceOf(product);
    items.push({ id, title: product.title, qty, price, warrantyMonths: product.warrantyMonths });
    subtotal += price * qty;
  }

  const customerEmail = body.customerEmail ? cleanEmail(body.customerEmail) : "";
  if (body.customerEmail && !customerEmail) return badRequest(res, "Invalid email");

  // Coupon: validated against stored coupons; an invalid code rejects the
  // order instead of silently charging full price or trusting a discount.
  let discountAmount = 0;
  let freeDelivery = false;
  const couponCode = cleanString(body.couponCode, 1, 40)?.toUpperCase() || undefined;
  if (couponCode) {
    const result = validateCoupon(await findCoupon(couponCode), subtotal);
    if (!result.valid) return badRequest(res, result.error);
    discountAmount = result.discount;
    freeDelivery = result.freeDelivery;
  }

  const zoneId = cleanString(body.zone, 1, 100);
  const zone = (await listZones()).find((z) => z.id === zoneId);
  if (!zone) return badRequest(res, "Unknown delivery zone");
  const shippingFee = freeDelivery ? 0 : deliveryCharge(zone, subtotal);
  const totalAmount = Math.round((subtotal - discountAmount + shippingFee) * 100) / 100;

  const order: Order = {
    // S6: server-generated, unguessable enough, never client-chosen.
    orderNumber: `CHD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    customerName,
    customerPhone,
    customerEmail: customerEmail || "",
    items,
    totalAmount,
    shippingFee,
    couponCode,
    discountAmount: discountAmount || undefined,
    zone: zone.id,
    deliveryAddress,
    paymentMethod,
    paymentStatus: "UNPAID",
    orderStatus: "PENDING",
    userId: req.userId,
    idempotencyKey,
    createdAt: new Date().toISOString(),
  };
  let saved: Order;
  let duplicate: boolean;
  try {
    // F5: stock is checked + reduced atomically inside createOrderServer;
    // a duplicate idempotencyKey reserves nothing and returns the original.
    ({ order: saved, duplicate } = await createOrderServer(order));
  } catch (err) {
    if (err instanceof InsufficientStockError)
      return res.status(409).json({
        error: err.message,
        code: err.code,
        productId: err.productId,
        available: err.available,
        requested: err.requested,
      });
    throw err;
  }
  if (!duplicate) cacheClear(); // stock changed — product list must not go stale
  if (!duplicate) {
    // Await side-effects before responding: on Vercel serverless the
    // function freezes after the response, so fire-and-forget fetches
    // (Airtable/n8n/email) may never run. allSettled = never fail order.
    await Promise.allSettled([
      sendOrderEmail(saved, "created"),
      createNotification("New order 🛒", `${saved.orderNumber} — ৳${saved.totalAmount}`),
      dispatchAutomation("order.created", {
      OrderNumber: saved.orderNumber,
      CustomerName: saved.customerName,
      CustomerPhone: saved.customerPhone,
      CustomerEmail: saved.customerEmail,
      TotalAmount: saved.totalAmount,
      PaymentMethod: saved.paymentMethod,
      PaymentStatus: saved.paymentStatus,
        OrderStatus: saved.orderStatus,
      }),
    ]);
  }
  res.status(duplicate ? 200 : 201).json({ ok: true, duplicate, order: saved, orderNumber: saved.orderNumber });
});

// PATCH /api/orders/:orderNumber/status (admin) { orderStatus?, paymentStatus? }
router.patch("/:orderNumber/status", requireAdmin, async (req, res) => {
  const orderNumber = cleanString(req.params.orderNumber, 3, 64);
  if (!orderNumber) return badRequest(res, "Invalid order number");
  const patch: { orderStatus?: string; paymentStatus?: string } = {};
  if (req.body?.orderStatus !== undefined) {
    if (!ORDER_STATUSES.has(req.body.orderStatus)) return badRequest(res, "Unknown order status");
    patch.orderStatus = req.body.orderStatus;
  }
  if (req.body?.paymentStatus !== undefined) {
    if (!PAYMENT_STATUSES.has(req.body.paymentStatus))
      return badRequest(res, "Unknown payment status");
    patch.paymentStatus = req.body.paymentStatus;
  }
  if (!patch.orderStatus && !patch.paymentStatus) return badRequest(res, "Nothing to update");
  let order;
  try {
    // F5: CANCELLED restores reserved stock exactly once (in the store).
    order = await updateOrderStatusServer(orderNumber, patch);
  } catch (err) {
    if (err instanceof InsufficientStockError)
      return res.status(409).json({ error: err.message, code: err.code, productId: err.productId, available: err.available });
    throw err;
  }
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (patch.orderStatus) cacheClear();
  res.json({ ok: true, order });
});

// POST /api/orders/:orderNumber/cancel — F5/F2: the owner (or an admin)
// cancels a PENDING/CONFIRMED order; reserved stock is restored once.
// Cancelling again is idempotent. Someone else's order looks like 404.
router.post("/:orderNumber/cancel", requireAuth, async (req, res) => {
  const orderNumber = cleanString(req.params.orderNumber, 3, 64);
  if (!orderNumber) return badRequest(res, "Invalid order number");
  const existing: any = await getOrderServer(orderNumber);
  if (!existing || (existing.userId !== req.userId && req.userRole !== "ADMIN"))
    return res.status(404).json({ error: "Order not found" });
  if (existing.orderStatus === "CANCELLED")
    return res.json({ ok: true, alreadyCancelled: true, order: existing });
  if (existing.orderStatus !== "PENDING" && existing.orderStatus !== "CONFIRMED")
    return res.status(409).json({
      error: `A ${existing.orderStatus.toLowerCase()} order cannot be cancelled online. Please contact support.`,
      code: "ORDER_NOT_CANCELLABLE",
    });
  const order = await updateOrderStatusServer(orderNumber, { orderStatus: "CANCELLED" });
  cacheClear();
  createNotification("Order cancelled", `${orderNumber} was cancelled; stock restored.`).catch(() => {});
  res.json({ ok: true, order });
});

export default router;
