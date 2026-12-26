import crypto from "crypto";
import { getOrderServer, listProducts } from "./store";
// Webhook dispatcher for n8n / Zapier / Airtable sync.
// No-op (logged as SKIPPED) when env URLs are missing — preview-safe.
export type SyncLog = { id: string; target: string; event: string; status: string; at: string };
const logs: SyncLog[] = [];
export const getSyncLogs = () => logs;
function sign(payload: string) {
  const secret = process.env.WEBHOOK_SECRET || "";
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

// Fields that exist in Sahadat's Airtable "Chahida_Orders" table. Airtable
// rejects the whole record if an unknown field is sent, so Airtable gets
// only these; n8n/Zapier get the full enriched payload below.
const AIRTABLE_FIELDS = [
  "OrderNumber",
  "CustomerName",
  "CustomerPhone",
  "TotalAmount",
  "PaymentMethod",
  "PaymentStatus",
  "OrderStatus",
  "TransactionID",
] as const;

function airtableFields(data: Record<string, unknown>) {
  const fields: Record<string, unknown> = {};
  for (const key of AIRTABLE_FIELDS)
    if (data[key] !== undefined && data[key] !== "") fields[key] = data[key];
  return fields;
}

// Add customer email + per-item stock to order events so n8n can email the
// customer and warn on low stock. Best-effort: if the order/product lookup
// fails, the original payload is sent unchanged.
async function enrichOrderData(data: unknown): Promise<unknown> {
  if (!data || typeof data !== "object") return data;
  const record = { ...(data as Record<string, unknown>) };
  const orderNumber = typeof record.OrderNumber === "string" ? record.OrderNumber : "";
  if (!orderNumber) return record;
  try {
    const order: any = await getOrderServer(orderNumber);
    if (!order) return record;
    if (!record.CustomerEmail && order.customerEmail)
      record.CustomerEmail = order.customerEmail;
    if (!record.CustomerName && order.customerName) record.CustomerName = order.customerName;
    if (!record.CustomerPhone && order.customerPhone)
      record.CustomerPhone = order.customerPhone;
    if (record.TotalAmount === undefined && order.totalAmount !== undefined)
      record.TotalAmount = order.totalAmount;
    if (Array.isArray(order.items) && order.items.length) {
      const products = await listProducts();
      const stockById = new Map(products.map((p) => [p.id, p.stock]));
      const items = order.items.map((item: any) => {
        const stock = stockById.get(item.id);
        return {
          id: item.id,
          title: item.title,
          qty: item.qty,
          price: item.price,
          stock: stock ?? null,
          lowStock: typeof stock === "number" ? stock < 20 : false,
        };
      });
      record.Items = items;
      record.LowStockItems = items.filter((i: any) => i.lowStock);
      record.ItemCount = items.reduce((sum: number, i: any) => sum + (i.qty || 1), 0);
    }
  } catch {
    // Lookup failed — send the original payload rather than nothing.
  }
  return record;
}

export async function dispatchAutomation(event: string, data: unknown) {
  const targets: [string, string | undefined][] = [
    ["n8n", process.env.N8N_WEBHOOK_URL],
    ["Zapier", process.env.ZAPIER_WEBHOOK_URL],
    [
      "Airtable",
      process.env.AIRTABLE_API_KEY && process.env.AIRTABLE_BASE_ID
        ? `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/Chahida_Orders`
        : undefined,
    ],
  ];
  const enriched = await enrichOrderData(data);
  const payload = JSON.stringify({ event, data: enriched, at: new Date().toISOString() });
  for (const [name, url] of targets) {
    if (!url) {
      logs.unshift({
        id: Math.random().toString(36).slice(2),
        target: name,
        event,
        status: "SKIPPED (env not set)",
        at: new Date().toISOString(),
      });
      continue;
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": sign(payload),
          ...(name === "Airtable"
            ? { Authorization: `Bearer ${process.env.AIRTABLE_API_KEY}` }
            : {}),
        },
        body:
          name === "Airtable"
            ? JSON.stringify({
                records: [{ fields: airtableFields(enriched as Record<string, unknown>) }],
              })
            : payload,
      });
      logs.unshift({
        id: Math.random().toString(36).slice(2),
        target: name,
        event,
        status: res.ok ? "Synced ✓" : `Failed ${res.status}`,
        at: new Date().toISOString(),
      });
    } catch {
      logs.unshift({
        id: Math.random().toString(36).slice(2),
        target: name,
        event,
        status: "Failed (network)",
        at: new Date().toISOString(),
      });
    }
  }
  return logs.slice(0, 20);
}
