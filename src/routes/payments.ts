import { Router } from "express";
import { getOrderServer } from "../lib/store";

// Stripe Checkout (hosted page) — no SDK needed, plain HTTPS form POST.
// Test mode: put sk_test_... in STRIPE_SECRET_KEY (server .env only).
// BDT is a Stripe presentment currency, amount is in paisa (total * 100).
const router = Router();

router.post("/stripe/create-session", async (req, res) => {
  const orderNumber = String(req.body?.orderNumber || "").trim();
  if (!orderNumber) return res.status(400).json({ error: "orderNumber required" });

  const secret = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secret)
    return res.status(503).json({
      error: "Stripe is not configured yet — add STRIPE_SECRET_KEY to the server .env and restart.",
    });

  const order: any = await getOrderServer(orderNumber);
  if (!order) return res.status(404).json({ error: "Order not found on server" });
  if (order.paymentStatus === "PAID")
    return res.status(409).json({ error: "This order is already paid" });
  const total = Number(order.totalAmount);
  if (!Number.isFinite(total) || total <= 0)
    return res.status(400).json({ error: "Order total is invalid" });

  const client = (process.env.CLIENT_URL || "http://localhost:3100").split(",")[0].trim();
  const form = new URLSearchParams({
    mode: "payment",
    success_url: `${client}/orders?paid=1&order=${encodeURIComponent(orderNumber)}`,
    cancel_url: `${client}/checkout?cancelled=1`,
    client_reference_id: orderNumber,
    "metadata[orderNumber]": orderNumber,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "bdt",
    "line_items[0][price_data][unit_amount]": String(Math.round(total * 100)),
    "line_items[0][price_data][product_data][name]": `Chahida order ${orderNumber}`,
  });
  if (order.customerEmail) form.set("customer_email", String(order.customerEmail));

  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok || !data.url)
      return res.status(502).json({
        error: data?.error?.message || "Stripe could not create the checkout session",
      });
    res.json({ ok: true, url: data.url, sessionId: data.id });
  } catch {
    res.status(502).json({ error: "Could not reach Stripe — check server internet and try again" });
  }
});

export default router;
