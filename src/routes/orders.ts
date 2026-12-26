import { Router } from "express";
import crypto from "crypto";
import { Order, priceOf } from "../data/products";
import { deliveryCharge, validateCoupon } from "../data/commerce";
import {
  createOrderServer,
  findCoupon,
  getProductById,
  listOrdersServer,
  listZones,
  updateOrderStatusServer,
  createNotification,
} from "../lib/store";
import { dispatchAutomation, getSyncLogs } from "../lib/automation";
import { optionalAuth, requireAdmin } from "./auth";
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

const PAYMENT_METHODS = new Set(["BKASH", "NAGAD", "ROCKET", "STRIPE", "CARD", "COD"]);
const ORDER_STATUSES = new Set(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "CANCELLED"]);
const PAYMENT_STATUSES = new Set(["UNPAID", "PAID", "FAILED", "REFUNDED"]);

// GET /api/orders/track/:orderNumber — public tracking, status only
// (no customer name/phone/address leaks to whoever has the number).
router.get("/track/:orderNumber", async (req, res) => {
  const orders = await listOrdersServer();
  const o: any = orders.find((x: any) => x.orderNumber === req.params.orderNumber);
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

router.get("/", requireAdmin, async (_req, res) => {
  res.json({ orders: await listOrdersServer(), syncLogs: getSyncLogs() });
});

// POST /api/orders — S2/S6: the client sends only product IDs + quantities,
// coupon code and zone ID. Prices, discount, delivery fee, total and the
// order number are all computed/generated on the server from stored data;
// any price/total/orderNumber in the request body is ignored.
router.post("/", optionalAuth, async (req, res) => {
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
  const { order: saved, duplicate } = await createOrderServer(order);
  if (!duplicate) {
    createNotification("New order 🛒", `${saved.orderNumber} — ৳${saved.totalAmount}`).catch(() => {});
    dispatchAutomation("order.created", {
      OrderNumber: saved.orderNumber,
      CustomerName: saved.customerName,
      CustomerPhone: saved.customerPhone,
      CustomerEmail: saved.customerEmail,
      TotalAmount: saved.totalAmount,
      PaymentMethod: saved.paymentMethod,
      PaymentStatus: saved.paymentStatus,
      OrderStatus: saved.orderStatus,
    }).catch(() => {});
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
  const order = await updateOrderStatusServer(orderNumber, patch);
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.json({ ok: true, order });
});

export default router;
