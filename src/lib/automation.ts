import crypto from "crypto";
// Webhook dispatcher for n8n / Zapier / Airtable sync.
// No-op (logged as SKIPPED) when env URLs are missing — preview-safe.
export type SyncLog = { id: string; target: string; event: string; status: string; at: string };
const logs: SyncLog[] = [];
export const getSyncLogs = () => logs;
function sign(payload: string) {
  const secret = process.env.WEBHOOK_SECRET || "";
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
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
  const payload = JSON.stringify({ event, data, at: new Date().toISOString() });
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
          name === "Airtable" ? JSON.stringify({ records: [{ fields: data as object }] }) : payload,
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
