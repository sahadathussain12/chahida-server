import nodemailer from "nodemailer";
import type { Order } from "../data/products";

// Order congratulations email (Bangla + English).
// Transport: SMTP (SMTP_HOST/PORT/USER/PASS) via nodemailer, or Resend
// (RESEND_API_KEY) via fetch. If neither is configured the send is logged
// as SKIPPED — we never pretend an email was sent.

export type EmailResult = {
  status: "SENT" | "SKIPPED" | "FAILED";
  via?: "smtp" | "resend";
  reason?: string;
};

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const taka = (n: number) => "৳" + Number(n || 0).toLocaleString("en-IN");

export function renderOrderEmail(order: Order, kind: "created" | "paid" = "created") {
  const paid = kind === "paid" || order.paymentStatus === "PAID";
  const subject = paid
    ? `🎉 Congratulations! Payment confirmed — Order ${order.orderNumber} | Chahida`
    : `🎉 Congratulations! Your order is confirmed — ${order.orderNumber} | Chahida`;
  const headline = paid
    ? "Congratulations! Payment confirmed ✅"
    : "Congratulations! Your order is confirmed 🎉";
  const headlineBn = paid
    ? "অভিনন্দন! আপনার পেমেন্ট নিশ্চিত হয়েছে।"
    : "অভিনন্দন! আপনার অর্ডারটি সফলভাবে নেওয়া হয়েছে।";
  const rows = (order.items || [])
    .map(
      (i) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #eee">${esc(i.title)}</td>` +
        `<td style="padding:8px 12px;border-bottom:1px solid #eee;text-align:center">× ${esc(i.qty)}</td>` +
        `<td style="padding:8px 12px;border-bottom:1px solid #eee;text-align:right">${taka(i.price * i.qty)}</td></tr>`,
    )
    .join("");
  const html = `<!doctype html>
<html lang="bn"><body style="margin:0;background:#f4f4f8;font-family:Arial,'Hind Siliguri',sans-serif;color:#18181b">
<div style="max-width:600px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #e4e4e7">
  <div style="background:linear-gradient(135deg,#7c3aed,#4f46e5,#0891b2);color:#fff;padding:28px 24px">
    <div style="font-size:22px;font-weight:700">${headline}</div>
    <div style="margin-top:6px;font-size:15px;opacity:.95">${headlineBn}</div>
  </div>
  <div style="padding:24px">
    <p>প্রিয় <b>${esc(order.customerName)}</b>, Chahida-তে অর্ডার করার জন্য ধন্যবাদ! / Thank you for ordering from Chahida.</p>
    <p><b>Order number / অর্ডার নম্বর:</b> ${esc(order.orderNumber)}<br>
    <b>Payment / পেমেন্ট:</b> ${esc(order.paymentMethod)} — ${esc(order.paymentStatus)}<br>
    <b>Order status / অর্ডারের অবস্থা:</b> ${esc(order.orderStatus)}</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0">
      <tr><th style="text-align:left;padding:8px 12px;background:#f4f4f5">Item / পণ্য</th>
      <th style="padding:8px 12px;background:#f4f4f5">Qty</th>
      <th style="text-align:right;padding:8px 12px;background:#f4f4f5">Price / দাম</th></tr>
      ${rows}
      <tr><td colspan="2" style="padding:8px 12px;text-align:right">Delivery / ডেলিভারি</td>
      <td style="padding:8px 12px;text-align:right">${taka(order.shippingFee)}</td></tr>
      ${order.discountAmount ? `<tr><td colspan="2" style="padding:8px 12px;text-align:right">Discount / ছাড়</td><td style="padding:8px 12px;text-align:right">−${taka(order.discountAmount)}</td></tr>` : ""}
      <tr><td colspan="2" style="padding:10px 12px;text-align:right;font-weight:700">Total / মোট</td>
      <td style="padding:10px 12px;text-align:right;font-weight:700">${taka(order.totalAmount)}</td></tr>
    </table>
    <p><b>Delivery address / ডেলিভারির ঠিকানা:</b><br>${esc(order.deliveryAddress)}<br>
    <b>Phone / ফোন:</b> ${esc(order.customerPhone)}</p>
    <p style="color:#52525b">আমাদের টিম শীঘ্রই যোগাযোগ করবে। অর্ডার track করতে order number-টি রাখুন।<br>
    Our team will contact you soon. Please keep your order number for tracking.</p>
    <p style="margin-top:24px">— Chahida (চাহিদা) 💜</p>
  </div>
</div></body></html>`;
  const text =
    `${headline}\n${headlineBn}\n\n` +
    `Order: ${order.orderNumber}\nTotal: ${taka(order.totalAmount)}\n` +
    `Payment: ${order.paymentMethod} (${order.paymentStatus})\n` +
    `Delivery: ${order.deliveryAddress}\n\nThank you for ordering from Chahida!`;
  return { subject, html, text };
}

function fromAddress() {
  return (
    process.env.EMAIL_FROM?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    process.env.SMTP_USER?.trim() ||
    "Chahida <onboarding@resend.dev>"
  );
}

export async function sendOrderEmail(
  order: Order,
  kind: "created" | "paid" = "created",
): Promise<EmailResult> {
  const to = (order.customerEmail || "").trim();
  if (!to) {
    console.log(`[email] SKIPPED order ${order.orderNumber}: no customer email`);
    return { status: "SKIPPED", reason: "no customer email" };
  }
  const { subject, html, text } = renderOrderEmail(order, kind);
  try {
    if (process.env.SMTP_HOST?.trim()) {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST.trim(),
        port,
        secure: port === 465,
        auth:
          process.env.SMTP_USER && process.env.SMTP_PASS
            ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
            : undefined,
      });
      await transporter.sendMail({ from: fromAddress(), to, subject, html, text });
      console.log(`[email] SENT via smtp to ${to} order ${order.orderNumber}`);
      return { status: "SENT", via: "smtp" };
    }
    if (process.env.RESEND_API_KEY?.trim()) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from: fromAddress(), to: [to], subject, html, text }),
      });
      if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
      console.log(`[email] SENT via resend to ${to} order ${order.orderNumber}`);
      return { status: "SENT", via: "resend" };
    }
    console.log(
      `[email] SKIPPED order ${order.orderNumber}: SMTP/RESEND env not set`,
    );
    return { status: "SKIPPED", reason: "SMTP/RESEND env not set" };
  } catch (err: any) {
    console.warn(`[email] FAILED order ${order.orderNumber}: ${err?.message || err}`);
    return { status: "FAILED", reason: String(err?.message || err) };
  }
}
