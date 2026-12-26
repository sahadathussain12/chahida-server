import { Router } from "express";
import { Order } from "../data/products";
import { saveOrderServer, listOrdersServer, updateOrderStatusServer, createNotification } from "../lib/store";
import { dispatchAutomation, getSyncLogs } from "../lib/automation";
import { requireAdmin } from "./auth";
import {
  badRequest,
  cleanEmail,
  cleanInt,
  cleanNumber,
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

router.post("/", async (req, res) => {
  const body = req.body || {};
  const orderNumber = cleanString(body.orderNumber, 3, 64);
  const customerName = cleanString(body.customerName, 2, 100);
  const customerPhone = cleanPhone(body.customerPhone);
  const deliveryAddress = cleanString(body.deliveryAddress, 5, 500);
  const totalAmount = cleanNumber(body.totalAmount, 0, 100_000_000);
  const shippingFee = cleanNumber(body.shippingFee ?? 0, 0, 100_000);
  const paymentMethod = cleanString(body.paymentMethod, 2, 20)?.toUpperCase();

  if (!orderNumber) return badRequest(res, "Invalid order number");
  if (!customerName) return badRequest(res, "Customer name is required (2-100 characters)");
  if (!customerPhone) return badRequest(res, "Valid Bangladeshi mobile number is required");
  if (!deliveryAddress) return badRequest(res, "Delivery address is required");
  if (totalAmount === null || shippingFee === null) return badRequest(res, "Invalid amount");
  if (!paymentMethod || !PAYMENT_METHODS.has(paymentMethod))
    return badRequest(res, "Unknown payment method");
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50)
    return badRequest(res, "Order must have 1-50 items");

  const items: Order["items"] = [];
  for (const raw of body.items) {
    const id = cleanString(raw?.id, 1, 100);
    const title = cleanString(raw?.title, 1, 200);
    const qty = cleanInt(raw?.qty, 1, 100);
    const price = cleanNumber(raw?.price, 0, 10_000_000);
    const warrantyMonths = cleanInt(raw?.warrantyMonths ?? 0, 0, 120);
    if (!id || !title || qty === null || price === null || warrantyMonths === null)
      return badRequest(res, "Invalid order item");
    items.push({ id, title, qty, price, warrantyMonths });
  }

  const customerEmail = body.customerEmail ? cleanEmail(body.customerEmail) : "";
  if (body.customerEmail && !customerEmail) return badRequest(res, "Invalid email");
  const discountAmount = cleanNumber(body.discountAmount ?? 0, 0, 100_000_000);
  if (discountAmount === null) return badRequest(res, "Invalid discount");

  // Server decides the starting status — a client can never send
  // paymentStatus:"PAID" and mark its own order paid. Payment is confirmed
  // only by the gateway webhook (or admin).
  const order: Order = {
    orderNumber,
    customerName,
    customerPhone,
    customerEmail: customerEmail || "",
    items,
    totalAmount,
    shippingFee,
    couponCode: cleanString(body.couponCode, 1, 40)?.toUpperCase() || undefined,
    discountAmount,
    zone: cleanString(body.zone, 1, 100) || "",
    deliveryAddress,
    paymentMethod,
    paymentStatus: "UNPAID",
    orderStatus: "PENDING",
    idempotencyKey: cleanString(body.idempotencyKey, 1, 128) || orderNumber,
    createdAt: new Date().toISOString(),
  };
  await saveOrderServer(order);
  createNotification("New order 🛒", `${order.orderNumber} — ৳${order.totalAmount}`).catch(() => {});
  // Fire-and-forget CRM/automation sync (n8n, Zapier, Airtable).
  dispatchAutomation("order.created", {
    OrderNumber: order.orderNumber,
    CustomerName: order.customerName,
    CustomerPhone: order.customerPhone,
    CustomerEmail: order.customerEmail,
    TotalAmount: order.totalAmount,
    PaymentMethod: order.paymentMethod,
    PaymentStatus: order.paymentStatus,
    OrderStatus: order.orderStatus,
  }).catch(() => {});
  res.status(201).json({ ok: true, orderNumber: order.orderNumber });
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
