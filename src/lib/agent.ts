import { PRODUCTS, CATEGORIES, fmt, priceOf, Order } from "../data/products";
// Chahida Sahay — rule-based assistant over seed data (7-layer context design:
// system rules, tools, RAG from catalog, few-shot style, history, profile, query).
// Swap in AI_API_KEY later for an LLM; answers never invent price/stock.
export function agentReply(
  qRaw: string,
  orders: Order[] = [],
): { text: string; products?: string[] } {
  const q = qRaw.toLowerCase();
  const orderMatch = qRaw.toUpperCase().match(/CHD-[A-Z0-9]+/);
  if (orderMatch || q.includes("অর্ডার কোথায়") || (q.includes("order") && q.includes("where"))) {
    const o = orders.find((x) => x.orderNumber === orderMatch?.[0]) || orders[0];
    if (!o)
      return {
        text: "আপনার কোনো অর্ডার পাইনি। অর্ডার নম্বরটা দিন (যেমন CHD-XXXXXX), আমি চেক করে দিচ্ছি। / Please share your order number.",
      };
    return {
      text: `অর্ডার ${o.orderNumber}: অবস্থা ${o.orderStatus}, পেমেন্ট ${o.paymentStatus} (${o.paymentMethod}), মোট ${fmt(o.totalAmount)}। ${o.paymentStatus === "UNPAID" ? "My Orders পেজে Pay Now বাটনে আবার পেমেন্ট করতে পারবেন।" : "ধন্যবাদ, পেমেন্ট সম্পন্ন হয়েছে।"}`,
    };
  }
  if (q.includes("ওয়ারেন্টি") || q.includes("warranty")) {
    const items = orders.flatMap((o) =>
      o.items
        .filter((i) => i.warrantyMonths > 0)
        .map((i) => `${i.title} — ${i.warrantyMonths} মাস ওয়ারেন্টি (অর্ডার ${o.orderNumber})`),
    );
    return {
      text: items.length
        ? "আপনার ওয়ারেন্টি:\n" + items.join("\n") + "\nবিস্তারিত Digital Warranty Vault-এ দেখুন।"
        : "ওয়ারেন্টি আছে এমন প্রোডাক্টে (ইলেকট্রনিক্স, অ্যাপ্লায়েন্স) কেনার পর Vault-এ মেয়াদ ট্র্যাক হয়। যেমন Power Bank-এ ১২ মাস, Earbuds-এ ৬ মাস ওয়ারেন্টি।",
    };
  }
  if (
    q.includes("পেমেন্ট কেটে") ||
    (q.includes("payment") && (q.includes("fail") || q.includes("কেটে")))
  ) {
    return {
      text: "চিন্তা করবেন না। পেমেন্ট কেটে গেলে সার্ভার webhook দিয়ে অর্ডার নিজে নিজে PAID হয়ে যায়, নেট গেলেও অর্ডার হারায় না। My Orders-এ দেখুন — UNPAID থাকলে Pay Now দিয়ে আবার চেষ্টা করুন, টাকা কেটে থাকলে অর্ডার নম্বর দিয়ে আমাকে বলুন, সাপোর্ট টিকিট খুলে দেব।",
    };
  }
  const budgetMatch = q
    .replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)))
    .match(/(\d{3,6})/);
  const budget = budgetMatch ? parseInt(budgetMatch[1]) : null;
  const hits = PRODUCTS.filter(
    (x) =>
      x.tags.some((t) => q.includes(t.toLowerCase())) ||
      q.includes(x.title.toLowerCase().split(" ")[0]) ||
      CATEGORIES.some((c) => c.id === x.category && (q.includes(c.bn) || q.includes(c.id))),
  );
  let list = hits.length ? hits : PRODUCTS.filter((x) => x.rating >= 4.7);
  if (budget) list = list.filter((x) => priceOf(x) <= budget);
  list = [...list].sort((a, b) => b.rating - a.rating).slice(0, 4);
  if (!list.length)
    return {
      text: `দুঃখিত, ${budget ? fmt(budget) + " বাজেটে " : ""}মিলল না। বাজেট একটু বাড়িয়ে বা অন্য ক্যাটাগরি বলে দেখুন।`,
    };
  return {
    text:
      (budget ? `${fmt(budget)} বাজেটের মধ্যে সেরা সাজেশন:\n` : "আপনার জন্য সাজেশন:\n") +
      list
        .map(
          (x) =>
            `• ${x.title} — ${fmt(priceOf(x))}${x.warrantyMonths ? `, ${x.warrantyMonths} মাস ওয়ারেন্টি` : ""}, স্টক ${x.stock}টি`,
        )
        .join("\n"),
    products: list.map((x) => x.id),
  };
}
export const QUICK_CHIPS = [
  "আমার অর্ডার কোথায়?",
  "পেমেন্ট কেটে নিয়েছে কিন্তু অর্ডার হয়নি",
  "ওয়ারেন্টি চেক করব",
  "বাজেট ২৫০০, ছাতা আর শার্ট চাই",
  "বৃষ্টির জন্য কী কী আছে?",
];
