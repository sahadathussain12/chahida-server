import { Router } from "express";
import crypto from "crypto";
import { claimIdempotency, getOrderServer, markOrderPaidServer, createNotification } from "../lib/store";
import { dispatchAutomation } from "../lib/automation";
import { sendOrderEmail } from "../lib/email";

// Payment confirmation (S1/S4): an order becomes PAID only after verified
// server-side gateway confirmation (Stripe webhook below) or by an admin
// (PATCH /api/orders/:orderNumber/status). There is deliberately NO public
// "simulate payment" endpoint — non-Stripe orders stay UNPAID until an
// admin verifies payment (e.g. Cash on Delivery collected).
const router = Router();

async function markPaid(orderNumber: string, method: string, transactionId?: string) {
  const transitioned = await markOrderPaidServer(orderNumber);
  if (!transitioned) return; // already PAID — do not re-notify/re-dispatch
  const order: any = await getOrderServer(orderNumber).catch(() => null);
  // Awaited (allSettled): serverless freezes after response — see orders.ts.
  await Promise.allSettled([
    order ? sendOrderEmail(order, "paid") : Promise.resolve(),
    createNotification("Payment confirmed ✅", `${orderNumber} is now PAID.`),
    order?.userId
      ? createNotification("Payment confirmed ✅", `${orderNumber} is now PAID.`, {
          userId: order.userId,
        })
      : Promise.resolve(),
    dispatchAutomation("payment.confirmed", {
      OrderNumber: orderNumber,
      PaymentMethod: method,
      TransactionID: transactionId,
      PaymentStatus: "PAID",
      OrderStatus: "CONFIRMED",
    }),
  ]);
}

// Stripe webhook — raw body (mounted with express.raw in index.ts).
// S4: rejected entirely without STRIPE_WEBHOOK_SECRET; signature and
// timestamp tolerance verified; amount/currency/payment status must match
// the stored order before it is marked PAID.
router.post("/stripe", async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret)
    return res.status(503).json({ error: "Stripe webhook is not configured" });

  const raw: Buffer = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(JSON.stringify(req.body || {}));
  const header = String(req.headers["stripe-signature"] || "");
  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2).map((x) => x?.trim());
    if (key === "t") timestamp = Number(value);
    if (key === "v1" && value) signatures.push(value);
  }
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300)
    return res.status(400).json({ error: "Stripe webhook timestamp outside tolerance" });
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${raw.toString("utf8")}`)
    .digest("hex");
  const verified = signatures.some(
    (sig) =>
      sig.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)),
  );
  if (!verified) return res.status(400).json({ error: "Invalid Stripe signature" });

  let event: any;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }
  if (event.type === "checkout.session.completed") {
    const s = event.data?.object || {};
    const orderNumber = s.metadata?.orderNumber || s.client_reference_id;
    const order: any = orderNumber ? await getOrderServer(orderNumber) : null;
    const expectedAmount = order ? Math.round(Number(order.totalAmount) * 100) : -1;
    const matches =
      order &&
      s.payment_status === "paid" &&
      String(s.currency || "").toLowerCase() === "bdt" &&
      Number(s.amount_total) === expectedAmount;
    if (!matches) {
      console.warn("Stripe webhook ignored: amount/currency/status mismatch", orderNumber);
      return res.json({ received: true });
    }
    if (claimIdempotency(`stripe-${event.id || s.id}`))
      await markPaid(orderNumber, "STRIPE", s.payment_intent || s.id);
  }
  res.json({ received: true });
});

export default router;
