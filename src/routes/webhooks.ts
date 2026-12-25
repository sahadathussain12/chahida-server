import { Router } from "express";
import { claimIdempotency } from "../lib/store";
import { dispatchAutomation } from "../lib/automation";

// Server-to-server payment confirmation (bKash/Nagad/Rocket/Stripe IPN).
// Idempotency key prevents double-processing if the gateway retries.
// Preview: no gateway signature check yet — add IPN validation before live.
const router = Router();

router.post("/payment", async (req, res) => {
  const { orderNumber, method, transactionId, idempotencyKey } = req.body || {};
  if (!orderNumber) return res.status(400).json({ error: "orderNumber required" });
  const key = idempotencyKey || `${orderNumber}-${transactionId || "pay"}`;
  if (!claimIdempotency(key))
    return res.json({ ok: true, duplicate: true, orderNumber, paymentStatus: "PAID", transactionId });
  dispatchAutomation("payment.confirmed", {
    OrderNumber: orderNumber,
    PaymentMethod: method,
    TransactionID: transactionId,
    PaymentStatus: "PAID",
  }).catch(() => {});
  res.json({ ok: true, orderNumber, paymentStatus: "PAID", orderStatus: "CONFIRMED", transactionId });
});

export default router;
