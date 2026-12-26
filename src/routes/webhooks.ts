import { Router } from "express";
import crypto from "crypto";
import { claimIdempotency, updateOrderStatusServer } from "../lib/store";
import { dispatchAutomation } from "../lib/automation";
import { createNotification } from "../lib/store";

// Server-to-server payment confirmation (bKash/Nagad/Rocket/Stripe IPN).
// Idempotency key prevents double-processing if the gateway retries.
const router = Router();

async function markPaid(orderNumber: string, method: string, transactionId?: string) {
  await updateOrderStatusServer(orderNumber, {
    paymentStatus: "PAID",
    orderStatus: "CONFIRMED",
  }).catch(() => {});
  createNotification("Payment confirmed ✅", `${orderNumber} is now PAID.`).catch(() => {});
  dispatchAutomation("payment.confirmed", {
    OrderNumber: orderNumber,
    PaymentMethod: method,
    TransactionID: transactionId,
    PaymentStatus: "PAID",
    OrderStatus: "CONFIRMED",
  }).catch(() => {});
}

// Generic IPN (bKash/Nagad/Rocket preview + Pay Now simulation).
router.post("/payment", async (req, res) => {
  const { orderNumber, method, transactionId, idempotencyKey } = req.body || {};
  if (!orderNumber) return res.status(400).json({ error: "orderNumber required" });
  const key = idempotencyKey || `${orderNumber}-${transactionId || "pay"}`;
  if (!claimIdempotency(key))
    return res.json({ ok: true, duplicate: true, orderNumber, paymentStatus: "PAID", transactionId });
  await markPaid(orderNumber, method || "UNKNOWN", transactionId);
  res.json({ ok: true, orderNumber, paymentStatus: "PAID", orderStatus: "CONFIRMED", transactionId });
});

// Stripe webhook — raw body (mounted with express.raw in index.ts).
// Signature verified when STRIPE_WEBHOOK_SECRET is set; without it the
// event is still accepted for local test mode but clearly logged.
router.post("/stripe", async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
  if (secret) {
    const header = String(req.headers["stripe-signature"] || "");
    const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${parts.t}.${raw.toString("utf8")}`)
      .digest("hex");
    const ok =
      parts.v1 &&
      parts.v1.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
    if (!ok) return res.status(400).json({ error: "Invalid Stripe signature" });
  } else {
    console.warn("Stripe webhook received without STRIPE_WEBHOOK_SECRET — signature not verified");
  }
  let event: any;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }
  if (event.type === "checkout.session.completed") {
    const s = event.data?.object || {};
    const orderNumber = s.metadata?.orderNumber || s.client_reference_id;
    if (orderNumber && claimIdempotency(`stripe-${event.id || s.id}`))
      await markPaid(orderNumber, "STRIPE", s.payment_intent || s.id);
  }
  res.json({ received: true });
});

export default router;
