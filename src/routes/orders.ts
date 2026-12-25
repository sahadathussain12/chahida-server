import { Router } from "express";
import { saveOrderServer, listOrdersServer } from "../lib/store";
import { dispatchAutomation, getSyncLogs } from "../lib/automation";

const router = Router();

router.get("/", async (_req, res) => {
  res.json({ orders: await listOrdersServer(), syncLogs: getSyncLogs() });
});

router.post("/", async (req, res) => {
  const order = req.body;
  if (!order?.orderNumber || !Array.isArray(order.items))
    return res.status(400).json({ error: "Invalid order" });
  order.paymentStatus = order.paymentStatus || "UNPAID";
  order.orderStatus = order.orderStatus || "PENDING";
  await saveOrderServer(order);
  // Fire-and-forget CRM/automation sync (n8n, Zapier, Airtable).
  dispatchAutomation("order.created", {
    OrderNumber: order.orderNumber,
    CustomerName: order.customerName,
    CustomerPhone: order.customerPhone,
    TotalAmount: order.totalAmount,
    PaymentMethod: order.paymentMethod,
    PaymentStatus: order.paymentStatus,
    OrderStatus: order.orderStatus,
  }).catch(() => {});
  res.json({ ok: true, orderNumber: order.orderNumber });
});

export default router;
