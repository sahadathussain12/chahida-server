import { Router } from "express";
import { agentReply, AgentReply, ChatTurn } from "../lib/agent";
import { priceOf, fmt, Order, Product } from "../data/products";
import { Coupon, DeliveryZone } from "../data/commerce";
import { listCoupons, listProducts, listZones } from "../lib/store";

// ─────────────────────────────────────────────────────────────────────────────
// Chahida Sahay API — POST /api/agent { message, history?, orders? }
//
// Two brains:
//  1. LLM brain (when AI_API_KEY is set): any OpenAI-compatible endpoint
//     (AI_BASE_URL, AI_MODEL) with a system prompt + the real product
//     catalog, so it chats naturally but never invents price/stock.
//  2. Rule-based brain (lib/agent.ts): always available, no key needed,
//     and also the fallback if the LLM errors or times out.
//
// Order / warranty / payment answers always come from exact data (brain 2),
// never from the LLM — money facts must not be guessed.
// ─────────────────────────────────────────────────────────────────────────────
const router = Router();

// Intents answered from exact data only.
const EXACT_INTENTS = new Set(["order", "warranty", "payment-help"]);

function catalogContext(products: Product[]): string {
  return products.map(
    (x) =>
      `- id:${x.id} | ${x.title} (${x.bn}) | ${fmt(priceOf(x))} | stock ${x.stock} | ` +
      `warranty ${x.warrantyMonths} months | rating ${x.rating} | category ${x.category}`,
  ).join("\n");
}

function systemPrompt(orders: Order[], products: Product[], zoneRows: DeliveryZone[], couponRows: Coupon[]): string {
  const zones = zoneRows.map(
    (z) => `${z.name}: ${fmt(z.charge)}${z.freeAbove ? ` (free above ${fmt(z.freeAbove)})` : ""}`,
  ).join("; ");
  const coupons = couponRows.filter((c) => c.active).map((c) => c.code).join(", ");
  const orderInfo = orders.length
    ? orders.map((o) => `${o.orderNumber}: ${o.orderStatus}, payment ${o.paymentStatus}, total ${fmt(o.totalAmount)}`).join("; ")
    : "none";
  return [
    "You are Chahida Sahay, the friendly shopping assistant of Chahida, a Bangladeshi online shop.",
    "Chat like a warm human shop assistant, not a robot: short natural replies, a little warmth, one follow-up question when helpful.",
    "Reply in the user's own style: Bangla script if they write Bangla script, Banglish (Roman Bangla) if they write Banglish, English if they write English.",
    "Remember the conversation: their budget, who a gift is for, and products you already suggested.",
    "Recommend at most 3 products, each with a short reason. Only recommend products from the catalog below.",
    "NEVER invent prices, stock, discounts, delivery charges, or order status. Use only the data below. If unsure, say so and offer WhatsApp human support.",
    "Payment options: bKash, Nagad, Rocket, card, Cash on Delivery.",
    `Delivery zones: ${zones}. Delivery usually 2-4 days.`,
    `Active coupons: ${coupons}.`,
    `Customer orders: ${orderInfo}.`,
    "",
    "CATALOG (id | title | price | stock | warranty | rating | category):",
    catalogContext(products),
    "",
    'Reply with ONLY a JSON object, no markdown: {"text": "your chat reply", "products": ["product-id", ...], "chips": ["short follow-up", ...]}',
    "products: ids you mentioned (max 3, from catalog). chips: 2-3 short follow-up replies in the user's language.",
  ].join("\n");
}

async function llmReply(message: string, history: ChatTurn[], orders: Order[], products: Product[], zones: DeliveryZone[], coupons: Coupon[]): Promise<AgentReply | null> {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) return null;
  const baseUrl = (process.env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = process.env.AI_MODEL || "gpt-4o-mini";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.6,
        max_tokens: 500,
        messages: [
          { role: "system", content: systemPrompt(orders, products, zones, coupons) },
          ...history.slice(-10).map((h) => ({
            role: h.role === "bot" ? "assistant" : "user",
            content: h.text,
          })),
          { role: "user", content: message },
        ],
      }),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const raw: string = data?.choices?.[0]?.message?.content ?? "";
    const json = JSON.parse(raw.replace(/```json|```/g, "").trim());
    if (!json?.text || typeof json.text !== "string") return null;
    // Only allow real catalog ids — the LLM cannot invent products.
    const validIds = new Set(products.map((x) => x.id));
    const productIds = Array.isArray(json.products)
      ? json.products.filter((id: unknown) => typeof id === "string" && validIds.has(id)).slice(0, 3)
      : undefined;
    const chips = Array.isArray(json.chips)
      ? json.chips.filter((c: unknown) => typeof c === "string").slice(0, 3)
      : undefined;
    return { text: json.text, products: productIds, chips, intent: "llm" };
  } catch {
    return null; // network / timeout / bad JSON → rule-based fallback
  } finally {
    clearTimeout(timer);
  }
}

router.post("/", async (req, res) => {
  const { message, orders, history } = req.body || {};
  if (!message || typeof message !== "string" || message.trim().length === 0 || message.length > 1000)
    return res.status(400).json({ error: "message required (max 1000 characters)" });

  const safeOrders: Order[] = Array.isArray(orders) ? orders : [];
  const safeHistory: ChatTurn[] = Array.isArray(history)
    ? history
        .filter((h) => h && (h.role === "user" || h.role === "bot") && typeof h.text === "string")
        .slice(-10)
    : [];

  // F1: both brains answer from the live DB catalog (seller products,
  // real stock/prices) and DB zones/coupons — never the seed list alone.
  const [products, zones, coupons] = await Promise.all([
    listProducts(),
    listZones(),
    listCoupons(),
  ]);
  const rule = agentReply(message, safeOrders, safeHistory, products, { zones, coupons });
  if (rule.intent && EXACT_INTENTS.has(rule.intent)) return res.json(rule);

  const llm = await llmReply(message, safeHistory, safeOrders, products, zones, coupons);
  res.json(llm ?? rule);
});

export default router;
