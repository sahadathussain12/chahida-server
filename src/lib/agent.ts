import { PRODUCTS, CATEGORIES, fmt, priceOf, Order, Product } from "../data/products";
import { SEED_ZONES, SEED_COUPONS, Coupon, DeliveryZone } from "../data/commerce";

// ─────────────────────────────────────────────────────────────────────────────
// Chahida Sahay (চাহিদা সহায়) — conversational shopping assistant.
//
// Talks like a real chat, not a robot list:
//  • replies in the user's own style — Bangla script, Banglish, or English
//  • greetings / small talk / thanks / bye
//  • remembers the conversation (history): budget, gift context, and which
//    products it just suggested, so "prothom tar warranty ache?" works
//  • recommends products with a reason, then asks a follow-up question
//  • order / warranty / payment help from real order data
//
// Prices and stock always come from the catalog — never invented.
// On the server, routes/agent.ts upgrades this with a real LLM when
// AI_API_KEY is set; this rule-based brain is the always-on fallback
// (and the client's offline fallback).
// ─────────────────────────────────────────────────────────────────────────────

export type ChatTurn = { role: "user" | "bot"; text: string };
export type AgentReply = {
  text: string;
  products?: string[]; // product ids to show as cards under the message
  chips?: string[]; // follow-up quick-reply chips
  intent?: string; // internal: lets the server decide LLM vs exact-data reply
};

type Lang = "bn" | "banglish" | "en";
// Pick the reply in the user's language: t(lang, bangla, banglish, english)
const t = (lang: Lang, bn: string, banglish: string, en: string) =>
  lang === "bn" ? bn : lang === "banglish" ? banglish : en;

// ── Language detection: Bangla script → bn, Roman Bangla words → banglish ──
const BANGLISH_WORDS = [
  "ami", "tumi", "apni", "chai", "chaisi", "koto", "ache", "ase", "hobe", "dao", "daw",
  "bolo", "bolen", "valo", "bhalo", "dhonnobad", "assalamu", "alaikum", "salam", "jonno",
  "moddhe", "taka", "takar", "dam", "kinbo", "kinte", "lagbe", "dorkar", "kemon", "acho",
  "achis", "na", "ar", "ki", "konta", "eta", "ota", "prothom", "ditiyo", "aro", "onno",
  "gift", "upohar", "bondhu", "baba", "ma", "bou", "baccha", "brishti", "chata", "ghori",
  "modhu", "khata", "ha", "ji", "hmm", "ok", "thik", "accha", "bujhlam", "delivery",
  "order", "payment", "warranty", "cart", "add", "koro", "koren", "dekhao", "suggest",
  "kothay", "korbo", "ta", "tar", "gulo", "diben", "bolben", "janaben", "pabo", "nibo",
];
function detectLang(q: string, history: ChatTurn[]): Lang {
  if (/[ঀ-৿]/.test(q)) return "bn";
  const words = q.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const hits = words.filter((w) => BANGLISH_WORDS.includes(w)).length;
  if (hits >= 1 && hits / Math.max(words.length, 1) >= 0.25) return "banglish";
  if (hits >= 2) return "banglish";
  // Short follow-ups ("eta?", "ha") inherit the language used so far.
  const lastUser = [...history].reverse().find((h) => h.role === "user");
  if (lastUser && words.length <= 3) return detectLang(lastUser.text, []);
  return "en";
}

// ── Budget parsing: 2500, ২৫০০, 2.5k, 2.5 hajar, dui hajar, 2500 takar moddhe ──
function parseBudget(qRaw: string): number | null {
  const q = qRaw
    .toLowerCase()
    .replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)))
    .replace(/,/g, "");
  const wordNum: Record<string, number> = {
    ek: 1, dui: 2, tin: 3, char: 4, pach: 5, choy: 6, shat: 7, at: 8, noy: 9, dosh: 10,
    এক: 1, দুই: 2, তিন: 3, চার: 4, পাঁচ: 5,
  };
  const wordMatch = q.match(/(ek|dui|tin|char|pach|choy|shat|at|noy|dosh|এক|দুই|তিন|চার|পাঁচ)\s*(hajar|হাজার)/);
  if (wordMatch) return wordNum[wordMatch[1]] * 1000;
  const kMatch = q.match(/(\d+(?:\.\d+)?)\s*(k|hajar|হাজার)\b/);
  if (kMatch) return Math.round(parseFloat(kMatch[1]) * 1000);
  // A plain number counts as budget when it looks like money, not an order id.
  const m = q.match(/(?:budget|বাজেট)?\s*(\d{3,6})\s*(?:taka|takar|tk|টাকা|টাকার|er moddhe|এর মধ্যে|moddhe|মধ্যে)?/);
  if (m && /(budget|বাজেট|taka|tk|টাকা|moddhe|মধ্যে|under|below|within)/.test(q)) return parseInt(m[1]);
  if (m && parseInt(m[1]) >= 200 && parseInt(m[1]) <= 100000 && !/chd-/i.test(qRaw)) {
    // Bare number in a shopping message, e.g. "2500 e ki pabo?"
    if (/(ki|কী|pabo|পাব|chai|চাই|gift|উপহার|kinbo|কিনব|suggest)/.test(q)) return parseInt(m[1]);
  }
  return null;
}

// ── Product matching with Bangla/Banglish synonyms people actually type ─────
const SYNONYMS: Record<string, string[]> = {
  "umbrella-auto": ["chata", "ছাতা", "brishti", "বৃষ্টি"],
  "monsoon-combo": ["borsha", "বর্ষা", "raincoat", "brishti", "বৃষ্টি"],
  "smartwatch-fit": ["ghori", "ঘড়ি", "watch"],
  "earbuds-pro": ["earphone", "headphone", "kaner", "গান", "music"],
  "powerbank-20000": ["power bank", "powerbank", "charge", "চার্জ"],
  "pure-honey": ["modhu", "মধু", "honey"],
  "sylhet-tea": ["cha pata", "চা পাতা", "tea"],
  "electric-kettle": ["ketli", "কেটলি", "kettle"],
  "rice-cooker": ["cooker", "কুকার", "bhat", "ভাত"],
  "mini-fan": ["fan", "ফ্যান", "gorom", "গরম", "load shedding", "লোডশেডিং"],
  "cotton-shirt": ["shirt", "শার্ট", "jama", "জামা"],
  "wallet-leather": ["wallet", "ওয়ালেট", "manibag", "মানিব্যাগ"],
  "notebook-pack": ["khata", "খাতা", "notebook"],
  "desk-lamp": ["lamp", "ল্যাম্প", "bati", "পড়ার আলো"],
  calculator: ["calculator", "ক্যালকুলেটর"],
  "bp-monitor": ["bp", "pressure", "প্রেসার", "রক্তচাপ"],
  thermometer: ["thermometer", "জ্বর", "jor", "fever"],
  "sunscreen-spf50": ["sunscreen", "সানস্ক্রিন", "rod", "রোদ"],
  "rice-5kg": ["chal", "চাল", "rice"],
  "mustard-oil": ["tel", "তেল", "sorisha", "সরিষা"],
  "detergent-2kg": ["detergent", "সাবান", "kapor", "কাপড়"],
  "diaper-pack": ["diaper", "ডায়াপার"],
  "baby-lotion": ["lotion", "লোশন"],
  "feeding-bottle": ["bottle", "বোতল", "feeder"],
};
function matchProducts(q: string, catalog: Product[]): Product[] {
  const scored = catalog.map((x) => {
    let score = 0;
    const hay = [x.title.toLowerCase(), x.bn, ...x.tags.map((s) => s.toLowerCase())];
    for (const h of hay) if (h.length > 2 && q.includes(h)) score += 3;
    for (const s of SYNONYMS[x.id] ?? []) if (q.includes(s)) score += 3;
    const cat = CATEGORIES.find((c) => c.id === x.category);
    if (cat && (q.includes(cat.bn) || q.includes(cat.id))) score += 1;
    return { x, score };
  }).filter((s) => s.score > 0);
  return scored.sort((a, b) => b.score - a.score || b.x.rating - a.x.rating).map((s) => s.x);
}

// ── Conversation memory: what did we suggest / discuss before? ─────────────
function previousProducts(history: ChatTurn[], catalog: Product[]): Product[] {
  const lastBot = [...history].reverse().find((h) => h.role === "bot");
  if (!lastBot) return [];
  // Products are remembered in the order they were shown in that message.
  return catalog.filter((x) => lastBot.text.includes(x.title)).sort(
    (a, b) => lastBot.text.indexOf(a.title) - lastBot.text.indexOf(b.title),
  );
}
function previousBudget(history: ChatTurn[]): number | null {
  for (const h of [...history].reverse()) {
    if (h.role !== "user") continue;
    const b = parseBudget(h.text);
    if (b) return b;
  }
  return null;
}
const wasGiftTalk = (history: ChatTurn[]) =>
  history.some((h) => h.role === "user" && /(gift|উপহার|upohar)/i.test(h.text));

// Why this product? One short human reason, from real catalog facts.
function reasonFor(x: Product, lang: Lang): string {
  const bits: string[] = [];
  if (x.discountPrice) bits.push(t(lang, "এখন ছাড় চলছে", "ekhon discount cholche", "on discount now"));
  if (x.rating >= 4.7) bits.push(t(lang, `রেটিং ${x.rating}★, ক্রেতারা পছন্দ করেন`, `rating ${x.rating}★, customer ra pochondo kore`, `rated ${x.rating}★, customers love it`));
  if (x.warrantyMonths) bits.push(t(lang, `${x.warrantyMonths} মাস ওয়ারেন্টি আছে`, `${x.warrantyMonths} mas warranty ache`, `${x.warrantyMonths}-month warranty`));
  if (x.stock <= 20) bits.push(t(lang, `স্টক মাত্র ${x.stock}টি বাকি`, `stock matro ${x.stock}ti baki`, `only ${x.stock} left in stock`));
  return bits.slice(0, 2).join(", ");
}

// Conversational recommendation: intro line, items with reasons, follow-up.
function recommend(list: Product[], lang: Lang, intro: string, intent = "recommend"): AgentReply {
  // F5/F1: only recommend what is actually in stock right now.
  const shown = list.filter((x) => x.stock > 0).slice(0, 3);
  if (!shown.length)
    return {
      text: t(lang,
        "দুঃখিত, ওই পণ্যগুলো এখন স্টকে নেই। অন্য কিছু দেখাবো?",
        "Dukkho, oi product gulo ekhon stock e nai. Onno kichu dekhabo?",
        "Sorry, those are out of stock right now. Shall I show you something else?"),
      chips: QUICK_CHIPS,
      intent,
    };
  const lines = shown.map(
    (x) => `• ${x.title} — ${fmt(priceOf(x))}${reasonFor(x, lang) ? ` (${reasonFor(x, lang)})` : ""}`,
  );
  const followUp = t(
    lang,
    "কোনটা ভালো লাগলো? চাইলে কার্টে যোগ করে দিই, বা আরও অপশন দেখাই।",
    "Konta valo laglo? Chaile cart e add kore dei, ba aro option dekhai.",
    "Which one do you like? I can add it to your cart, or show more options.",
  );
  return {
    text: `${intro}\n${lines.join("\n")}\n${followUp}`,
    products: shown.map((x) => x.id),
    chips: [
      t(lang, "আরও দেখাও", "Aro dekhao", "Show more"),
      t(lang, "প্রথমটা কার্টে দাও", "Prothom ta cart e dao", "Add the first to cart"),
      t(lang, "Delivery charge?", "Delivery charge koto?", "Delivery charge?"),
    ],
    intent,
  };
}

const has = (q: string, ...words: string[]) => words.some((w) => q.includes(w));

// ── Main entry ───────────────────────────────────────────────────────────────
export function agentReply(
  qRaw: string,
  orders: Order[] = [],
  history: ChatTurn[] = [],
  // F1: the server passes the live DB catalog (seller products + real
  // stock); the seed catalog is only the offline/client fallback.
  catalog: Product[] = PRODUCTS,
  // Live delivery zones / coupons from the DB when the server has them;
  // seed values are only the offline fallback.
  shop: { zones?: DeliveryZone[]; coupons?: Coupon[] } = {},
): AgentReply {
  const q = qRaw.toLowerCase().trim();
  const lang = detectLang(qRaw, history);
  const prev = previousProducts(history, catalog);
  const budget = parseBudget(qRaw);
  const matched = matchProducts(q, catalog);

  // Greeting / small talk — short and warm, like a person.
  if (/^(assalamu|আসসালামু|সালাম|salam|hello|hi|hey|হাই|হ্যালো)/.test(q) && q.length < 40)
    return {
      text: t(lang,
        "ওয়ালাইকুম আসসালাম! 😊 আমি চাহিদা সহায়। আজ কী খুঁজছেন — নিজের জন্য কিছু, নাকি কাউকে উপহার দেবেন?",
        "Walaikum assalam! 😊 Ami Chahida Sahay. Aaj ki khujchen — nijer jonno kichu, naki kauke gift diben?",
        "Hello! 😊 I'm Chahida Sahay. What are you looking for today — something for yourself, or a gift?"),
      chips: [t(lang, "উপহার চাই", "Gift chai", "I need a gift"), t(lang, "Where is my order?", "Amar order kothay?", "Where is my order?"), t(lang, "কী কী আছে দেখাও", "Ki ki ache dekhao", "Show me products")],
      intent: "greeting",
    };
  if (has(q, "kemon acho", "kemon achen", "কেমন আছ", "how are you", "ki khobor", "কী খবর"))
    return {
      text: t(lang,
        "আলহামদুলিল্লাহ, ভালো আছি! 😊 আপনি কেমন আছেন? বলুন, আজ কীভাবে সাহায্য করতে পারি?",
        "Alhamdulillah, valo achi! 😊 Apni kemon achen? Bolun, aaj kivabe help korte pari?",
        "I'm doing great, thanks! 😊 How are you? Tell me, how can I help today?"),
      intent: "smalltalk",
    };
  if (has(q, "dhonnobad", "ধন্যবাদ", "thank", "shukriya", "শুকরিয়া"))
    return {
      text: t(lang,
        "আপনাকেও ধন্যবাদ! 😊 আর কিছু লাগলে বলবেন, আমি আছি।",
        "Apnakeo dhonnobad! 😊 Ar kichu lagle bolben, ami achi.",
        "You're most welcome! 😊 Anything else, just ask — I'm here."),
      intent: "thanks",
    };
  if (/^(bye|বিদায়|allah hafez|আল্লাহ হাফেজ|good night|শুভ রাত্রি)/.test(q))
    return {
      text: t(lang, "আল্লাহ হাফেজ! ভালো থাকবেন। আবার দরকার হলে আসবেন। 👋", "Allah hafez! Valo thakben. Abar dorkar hole ashben. 👋", "Goodbye! Take care, and come back anytime. 👋"),
      intent: "bye",
    };
  if (has(q, "tumi ke", "তুমি কে", "আপনি কে", "who are you", "tomar nam", "তোমার নাম", "your name"))
    return {
      text: t(lang,
        "আমি চাহিদা সহায় — চাহিদা শপের সহকারী। পণ্য খুঁজে দেওয়া, বাজেটে সেরাটা সাজেস্ট করা, অর্ডার আর ওয়ারেন্টি চেক — এসবেই আমি ভালো। কী দিয়ে শুরু করবো?",
        "Ami Chahida Sahay — Chahida shop er assistant. Product khuje deowa, budget e sera ta suggest kora, order ar warranty check — eshobei ami valo. Ki diye shuru korbo?",
        "I'm Chahida Sahay, the Chahida shop assistant. I help find products, suggest the best within your budget, and check orders and warranties. Where shall we start?"),
      intent: "identity",
    };
  if (has(q, "manush", "মানুষ", "human", "customer care", "কাস্টমার কেয়ার", "call", "কল", "whatsapp"))
    return {
      text: t(lang,
        "অবশ্যই! স্ক্রিনের WhatsApp বাটনে ট্যাপ করলেই আমাদের টিমের সাথে সরাসরি কথা বলতে পারবেন। আর আমি তো আছিই — ছোটখাটো প্রশ্নে আমিই সাহায্য করতে পারি। 😊",
        "Obosshoi! Screen er WhatsApp button e tap korlei amader team er sathe direct kotha bolte parben. Ar ami to achii — chotokhato proshne amii help korte pari. 😊",
        "Of course! Tap the WhatsApp button on screen to talk to our team directly. And I'm here too — I can help with most questions. 😊"),
      intent: "human",
    };

  // Order status — exact data only.
  const orderMatch = qRaw.toUpperCase().match(/CHD-[A-Z0-9]+/);
  if (orderMatch || has(q, "অর্ডার কোথায়", "order kothay", "order where", "where is my order", "অর্ডারের অবস্থা", "order status", "parcel", "পার্সেল")) {
    const o = orders.find((x) => x.orderNumber === orderMatch?.[0]) || orders[0];
    if (!o)
      return {
        text: t(lang,
          "আপনার অর্ডারটা খুঁজে পাচ্ছি না। অর্ডার নম্বরটা দেবেন? যেমন CHD-XXXXXX — তাহলেই চেক করে বলছি।",
          "Apnar order ta khuje pacchi na. Order number ta diben? Jemon CHD-XXXXXX — taholei check kore bolchi.",
          "I can't find your order yet. Could you share the order number, like CHD-XXXXXX? I'll check right away."),
        intent: "order",
      };
    const unpaid = o.paymentStatus === "UNPAID";
    return {
      text: t(lang,
        `পেয়েছি! অর্ডার ${o.orderNumber} — অবস্থা: ${o.orderStatus}, পেমেন্ট: ${o.paymentStatus} (${o.paymentMethod}), মোট ${fmt(o.totalAmount)}। ${unpaid ? "পেমেন্ট বাকি আছে — My Orders পেজে Pay Now বাটনে চাপ দিলেই আবার পেমেন্ট করতে পারবেন।" : "পেমেন্ট হয়ে গেছে, চিন্তা নেই। আর কিছু জানতে চান?"}`,
        `Peyechi! Order ${o.orderNumber} — obostha: ${o.orderStatus}, payment: ${o.paymentStatus} (${o.paymentMethod}), mot ${fmt(o.totalAmount)}. ${unpaid ? "Payment baki ache — My Orders page e Pay Now button e chap dilei abar payment korte parben." : "Payment hoye geche, chinta nei. Ar kichu jante chan?"}`,
        `Found it! Order ${o.orderNumber} — status: ${o.orderStatus}, payment: ${o.paymentStatus} (${o.paymentMethod}), total ${fmt(o.totalAmount)}. ${unpaid ? "Payment is pending — tap Pay Now on the My Orders page to retry." : "Payment is done, no worries. Anything else?"}`),
      intent: "order",
    };
  }

  // Payment failed / money deducted — reassure first, then steps.
  if (has(q, "পেমেন্ট কেটে", "টাকা কেটে", "taka kete", "payment fail", "payment hoyni", "পেমেন্ট হয়নি", "টাকা গেছে", "double payment"))
    return {
      text: t(lang,
        "চিন্তা করবেন না, টাকা হারাবে না। পেমেন্ট কাটলে সার্ভার নিজে webhook দিয়ে অর্ডার PAID করে দেয় — নেট চলে গেলেও। My Orders-এ একবার দেখুন তো; UNPAID থাকলে Pay Now দিয়ে আবার চেষ্টা করুন, আর টাকা কেটে থাকলে অর্ডার নম্বরটা আমাকে দিন, সাপোর্ট টিকিট খুলে দিচ্ছি।",
        "Chinta korben na, taka harabe na. Payment katle server nije webhook diye order PAID kore dey — net chole geleo. My Orders e ekbar dekhun to; UNPAID thakle Pay Now diye abar try korun, ar taka kete thakle order number ta amake din, support ticket khule dicchi.",
        "Don't worry, your money won't be lost. When payment is deducted, our server confirms the order via webhook — even if your internet drops. Check My Orders; if it shows UNPAID, retry with Pay Now, and if money was deducted, share the order number and I'll open a support ticket."),
      intent: "payment-help",
    };

  // Warranty — from the user's orders when available.
  if (has(q, "ওয়ারেন্টি", "warranty", "garantee", "গ্যারান্টি")) {
    // Follow-up about a suggested product: "prothom tar warranty ache?"
    const ref = referencedProduct(q, prev);
    if (ref)
      return {
        text: ref.warrantyMonths
          ? t(lang,
              `হ্যাঁ, ${ref.title}-এ ${ref.warrantyMonths} মাসের ওয়ারেন্টি আছে। কেনার পর Digital Warranty Vault-এ মেয়াদটা নিজে নিজে ট্র্যাক হবে, মেয়াদ শেষের আগে আমরা মনে করিয়েও দেব। কার্টে যোগ করবো?`,
              `Ha, ${ref.title} e ${ref.warrantyMonths} maser warranty ache. Kenar por Digital Warranty Vault e meyad ta nije nije track hobe, meyad shesher age amra mone koriyeo debo. Cart e add korbo?`,
              `Yes, ${ref.title} comes with a ${ref.warrantyMonths}-month warranty. After buying, the Digital Warranty Vault tracks it for you and we remind you before it expires. Shall I add it to your cart?`)
          : t(lang,
              `${ref.title}-এ ওয়ারেন্টি নেই, এটা দৈনন্দিন ব্যবহারের পণ্য। তবে কোনো সমস্যা হলে WhatsApp-এ জানাবেন, আমরা দেখবো।`,
              `${ref.title} e warranty nei, eta daily use er product. Tobe kono problem hole WhatsApp e janaben, amra dekhbo.`,
              `${ref.title} doesn't carry a warranty — it's an everyday item. But if anything goes wrong, message us on WhatsApp and we'll look into it.`),
        products: [ref.id],
        intent: "warranty",
      };
    const items = orders.flatMap((o) =>
      o.items.filter((i) => i.warrantyMonths > 0)
        .map((i) => `• ${i.title} — ${i.warrantyMonths} ${t(lang, "মাস", "mas", "months")} (${o.orderNumber})`),
    );
    return {
      text: items.length
        ? t(lang,
            `আপনার ওয়ারেন্টিগুলো:\n${items.join("\n")}\nবিস্তারিত আর বাকি মেয়াদ Digital Warranty Vault পেজে দেখতে পারবেন।`,
            `Apnar warranty gulo:\n${items.join("\n")}\nDetails ar baki meyad Digital Warranty Vault page e dekhte parben.`,
            `Your warranties:\n${items.join("\n")}\nSee details and remaining time in the Digital Warranty Vault.`)
        : t(lang,
            "ওয়ারেন্টিওয়ালা পণ্য (ইলেকট্রনিক্স, অ্যাপ্লায়েন্স) কিনলে মেয়াদটা Vault-এ ট্র্যাক হয়। যেমন Power Bank-এ ১২ মাস, Earbuds-এ ৬ মাস। কোন পণ্যের ওয়ারেন্টি জানতে চান?",
            "Warranty wala product (electronics, appliance) kinle meyad ta Vault e track hoy. Jemon Power Bank e 12 mas, Earbuds e 6 mas. Kon product er warranty jante chan?",
            "Warranty products (electronics, appliances) are tracked in the Vault after purchase — e.g. Power Bank 12 months, Earbuds 6 months. Which product's warranty do you want to know?"),
      intent: "warranty",
    };
  }

  // Delivery / payment methods / coupon / return — shop facts, conversationally.
  if (has(q, "delivery", "ডেলিভারি", "charge koto", "চার্জ কত", "koydin", "কয়দিন", "kobe pabo", "কবে পাব")) {
    const zones = (shop.zones?.length ? shop.zones : SEED_ZONES).map((z) => `• ${z.name}: ${fmt(z.charge)}${z.freeAbove ? ` (${fmt(z.freeAbove)}+ ${t(lang, "অর্ডারে ফ্রি", "order e free", "orders free")})` : ""}`).join("\n");
    return {
      text: t(lang,
        `ডেলিভারি চার্জ এলাকা অনুযায়ী:\n${zones}\nসাধারণত ২–৪ দিনে পৌঁছে যায়। আপনি কোন এলাকায় আছেন? তাহলে হিসাবটা ঠিকঠাক বলে দিই।`,
        `Delivery charge elaka onujayi:\n${zones}\nSadharonoto 2-4 dine pouche jay. Apni kon elakay achen? Tahole hisab ta thikthak bole dei.`,
        `Delivery charges by area:\n${zones}\nUsually arrives in 2–4 days. Which area are you in? I'll work out the exact total.`),
      intent: "delivery",
    };
  }
  if (has(q, "bkash", "বিকাশ", "nagad", "নগদ", "rocket", "রকেট", "cash on", "cod", "payment method", "পেমেন্ট কিভাবে", "payment kivabe", "card"))
    return {
      text: t(lang,
        "পেমেন্ট নিয়ে টেনশন নেই — bKash, Nagad, Rocket, কার্ড, এমনকি Cash on Delivery (পণ্য হাতে পেয়ে টাকা) সবই আছে। আপনি কোনটা পছন্দ করেন?",
        "Payment niye tension nei — bKash, Nagad, Rocket, card, emonki Cash on Delivery (product hate peye taka) soboi ache. Apni konta pochondo koren?",
        "No worries on payment — bKash, Nagad, Rocket, card, and even Cash on Delivery are all available. Which do you prefer?"),
      intent: "payment-methods",
    };
  if (has(q, "coupon", "কুপন", "discount", "ছাড়", "char ache", "offer", "অফার", "promo")) {
    const c = (shop.coupons?.length ? shop.coupons : SEED_COUPONS).filter((x) => x.active);
    return {
      text: t(lang,
        `আছে তো! এখন চলছে: ${c.map((x) => x.code).join(", ")}। Checkout-এ কোডটা বসালেই ছাড় পেয়ে যাবেন। কেনাকাটা শুরু করবো?`,
        `Ache to! Ekhon cholche: ${c.map((x) => x.code).join(", ")}. Checkout e code ta bosalei discount peye jaben. Kenakata shuru korbo?`,
        `Yes! Running now: ${c.map((x) => x.code).join(", ")}. Apply the code at checkout to get the discount. Shall we start shopping?`),
      intent: "coupon",
    };
  }
  if (has(q, "return", "রিটার্ন", "refund", "রিফান্ড", "ফেরত", "ferot", "change", "বদলি"))
    return {
      text: t(lang,
        "পণ্যে সমস্যা থাকলে ফেরত/বদলির ব্যবস্থা আছে — WhatsApp-এ অর্ডার নম্বর আর ছবি পাঠালেই টিম দেখে নেবে। আপনার কি কোনো অর্ডারে সমস্যা হয়েছে?",
        "Product e problem thakle return/change er bebostha ache — WhatsApp e order number ar chobi pathalei team dekhe nebe. Apnar ki kono order e problem hoyeche?",
        "If there's an issue with a product, return/exchange is available — send the order number and a photo on WhatsApp and the team will sort it. Is there a problem with an order?"),
      intent: "return",
    };

  // Follow-ups about the products just suggested ("eta koto?", "first ta add koro")
  const ref = referencedProduct(q, prev);
  if (ref && has(q, "dam", "দাম", "koto", "কত", "price", "stock", "স্টক", "ache ki", "আছে কি", "available")) {
    return {
      text: t(lang,
        `${ref.title} — দাম ${fmt(priceOf(ref))}${ref.discountPrice ? ` (আগে ছিল ${fmt(ref.price)})` : ""}, স্টকে ${ref.stock}টি আছে${ref.warrantyMonths ? `, ${ref.warrantyMonths} মাস ওয়ারেন্টিসহ` : ""}। নেবেন নাকি আরও কিছু দেখাবো?`,
        `${ref.title} — dam ${fmt(priceOf(ref))}${ref.discountPrice ? ` (age chilo ${fmt(ref.price)})` : ""}, stock e ${ref.stock}ti ache${ref.warrantyMonths ? `, ${ref.warrantyMonths} mas warranty soho` : ""}. Neben naki aro kichu dekhbo?`,
        `${ref.title} — ${fmt(priceOf(ref))}${ref.discountPrice ? ` (was ${fmt(ref.price)})` : ""}, ${ref.stock} in stock${ref.warrantyMonths ? `, with ${ref.warrantyMonths}-month warranty` : ""}. Want it, or shall I show more?`),
      products: [ref.id],
      intent: "followup",
    };
  }
  if ((ref || prev.length) && has(q, "add koro", "add koren", "cart e dao", "কার্টে দাও", "কার্টে যোগ", "add to cart", "eta nibo", "এটা নেব", "eta chai", "এটা চাই")) {
    const pick = ref ?? prev[0];
    return {
      text: t(lang,
        `ভালো পছন্দ! 😊 নিচে ${pick.title}-এর কার্ডে Add to Cart বাটনে চাপ দিলেই কার্টে চলে যাবে। আরও কিছু লাগবে, নাকি checkout-এর দিকে যাবো?`,
        `Valo pochondo! 😊 Niche ${pick.title} er card e Add to Cart button e chap dilei cart e chole jabe. Aro kichu lagbe, naki checkout er dike jabo?`,
        `Great choice! 😊 Tap Add to Cart on the ${pick.title} card below and it's in your cart. Anything else, or shall we head to checkout?`),
      products: [pick.id],
      intent: "add-to-cart",
    };
  }
  if (prev.length && has(q, "aro", "আরও", "onno", "অন্য", "more", "another", "aro dekhao", "আরও দেখাও")) {
    const b = budget ?? previousBudget(history);
    const shownIds = new Set(
      history.filter((h) => h.role === "bot").flatMap((h) =>
        catalog.filter((x) => h.text.includes(x.title)).map((x) => x.id),
      ),
    );
    const rest = catalog.filter((x) => !shownIds.has(x.id) && (!b || priceOf(x) <= b))
      .sort((a, c) => c.rating - a.rating);
    if (rest.length)
      return recommend(rest, lang, t(lang,
        "আরও কিছু অপশন দেখুন, এগুলোও ভালো:",
        "Aro kichu option dekhun, eguloo valo:",
        "Here are a few more good options:"));
  }
  if (/^(ha|হ্যাঁ|ji|জি|yes|ok|ঠিক আছে|thik ache|hmm|হুম)/.test(q) && prev.length) {
    const pick = prev[0];
    return {
      text: t(lang,
        `তাহলে ${pick.title} (${fmt(priceOf(pick))}) দিয়ে শুরু করি? নিচের কার্ডে Add to Cart চাপুন। আর বাজেটের মধ্যে আরও কিছু দেখতে চাইলে বলুন।`,
        `Tahole ${pick.title} (${fmt(priceOf(pick))}) diye shuru kori? Nicher card e Add to Cart chapun. Ar budget er moddhe aro kichu dekhte chaile bolun.`,
        `Shall we start with ${pick.title} (${fmt(priceOf(pick))})? Tap Add to Cart on the card below. Or tell me if you'd like more within budget.`),
      products: [pick.id],
      intent: "yes-followup",
    };
  }

  // Compare two products: "earbuds na powerbank, konta valo?"
  if (matched.length >= 2 && has(q, "konta", "কোনটা", "compare", "vs", "na ", "নাকি", "better", "valo hobe")) {
    const [a, b] = matched;
    const winner = a.rating + (a.warrantyMonths ? 0.1 : 0) >= b.rating + (b.warrantyMonths ? 0.1 : 0) ? a : b;
    const line = (x: Product) =>
      `• ${x.title} — ${fmt(priceOf(x))}, ${x.rating}★${x.warrantyMonths ? `, ${x.warrantyMonths} ${t(lang, "মাস ওয়ারেন্টি", "mas warranty", "mo warranty")}` : ""}`;
    return {
      text: t(lang,
        `দুটোই ভালো, পাশাপাশি রাখলে:\n${line(a)}\n${line(b)}\nআমার মতে ${winner.title} একটু এগিয়ে — ${reasonFor(winner, lang) || "ব্যবহারকারীদের পছন্দ"}। আপনার ব্যবহারটা কেমন হবে, সেটা বললে আরও নিশ্চিত করে বলতে পারি।`,
        `Dutoi valo, pashapashi rakhle:\n${line(a)}\n${line(b)}\nAmar mote ${winner.title} ektu egiye — ${reasonFor(winner, lang) || "user der pochondo"}. Apnar use ta kemon hobe, seta bolle aro nishchit kore bolte pari.`,
        `Both are good — side by side:\n${line(a)}\n${line(b)}\nI'd lean to ${winner.title} — ${reasonFor(winner, lang) || "a customer favourite"}. Tell me how you'll use it and I'll be more certain.`),
      products: [a.id, b.id],
      intent: "compare",
    };
  }

  // Gift talk: ask who + budget if unknown, else suggest for that person.
  const isGift = has(q, "gift", "উপহার", "upohar", "present");
  if (isGift || (wasGiftTalk(history) && (budget || matched.length))) {
    const person = giftPerson(q) ?? giftPerson(history.map((h) => h.text).join(" ").toLowerCase());
    const b = budget ?? previousBudget(history);
    if (!person && !b && !matched.length)
      return {
        text: t(lang,
          "উপহার! কার জন্য কিনছেন — মা, বাবা, বন্ধু, নাকি বাচ্চা? আর বাজেটটা কত রাখতে চান? তাহলে ঠিকঠাক সাজেস্ট করতে পারবো। 🎁",
          "Gift! Kar jonno kinchen — ma, baba, bondhu, naki baccha? Ar budget ta koto rakhte chan? Tahole thikthak suggest korte parbo. 🎁",
          "A gift! Who is it for — mother, father, a friend, or a baby? And what's your budget? Then I can suggest just the right thing. 🎁"),
        chips: [t(lang, "মায়ের জন্য, বাজেট ১৫০০", "Ma er jonno, budget 1500", "For mother, budget 1500"), t(lang, "বন্ধুর জন্য, বাজেট ২০০০", "Bondhur jonno, budget 2000", "For a friend, budget 2000"), t(lang, "বাচ্চার জন্য", "Bacchar jonno", "For a baby")],
        intent: "gift-ask",
      };
    // Merge tag-matched products with the gift-worthy pool (deduped),
    // so a gift search never returns just one lonely option.
    const seen = new Set<string>();
    let pool = [...matched, ...giftPool(person, catalog)].filter((x) =>
      seen.has(x.id) ? false : (seen.add(x.id), true),
    );
    if (b) pool = pool.filter((x) => priceOf(x) <= b);
    if (!pool.length && b) pool = catalog.filter((x) => priceOf(x) <= b).sort((a, c) => c.rating - a.rating);
    if (pool.length)
      return recommend(pool, lang, t(lang,
        `${person ? person.bn + " জন্য " : ""}${b ? fmt(b) + " বাজেটে " : ""}এগুলো উপহার হিসেবে দারুণ হবে:`,
        `${person ? person.banglish + " jonno " : ""}${b ? fmt(b) + " budget e " : ""}egulo gift hishebe darun hobe:`,
        `${person ? "For " + person.en + ", " : ""}${b ? "within " + fmt(b) + ", " : ""}these make lovely gifts:`), "gift");
    return {
      text: t(lang,
        `এই বাজেটে ঠিকঠাক উপহার মিলছে না। বাজেটটা একটু বাড়ালে ভালো অপশন পাবেন — কত পর্যন্ত যেতে পারবেন?`,
        `Ei budget e thikthak gift milche na. Budget ta ektu barale valo option paben — koto porjonto jete parben?`,
        `Nothing quite fits that budget for a gift. If you can stretch a little, there are great options — how far can you go?`),
      intent: "gift",
    };
  }

  // Budget shopping (with or without a specific product/category).
  if (budget) {
    let pool = matched.length ? matched.filter((x) => priceOf(x) <= budget) : [];
    if (!pool.length) pool = catalog.filter((x) => priceOf(x) <= budget).sort((a, c) => c.rating - a.rating);
    if (!pool.length)
      return {
        text: t(lang,
          `${fmt(budget)} বাজেটে এখন কিছু মিলছে না। সবচেয়ে কম দামেরটা ${fmt(Math.min(...catalog.map(priceOf)))} থেকে শুরু — বাজেট একটু বাড়িয়ে দেখবেন?`,
          `${fmt(budget)} budget e ekhon kichu milche na. Sobcheye kom damer ta ${fmt(Math.min(...catalog.map(priceOf)))} theke shuru — budget ektu bariye dekhben?`,
          `Nothing fits ${fmt(budget)} right now. Prices start from ${fmt(Math.min(...catalog.map(priceOf)))} — could you stretch the budget a bit?`),
        intent: "budget",
      };
    return recommend(pool, lang, t(lang,
      `${fmt(budget)} বাজেটের মধ্যে আমার পছন্দ এগুলো:`,
      `${fmt(budget)} budget er moddhe amar pochondo egulo:`,
      `Within ${fmt(budget)}, these are my picks:`), "budget");
  }

  // Specific product / category search.
  if (matched.length) {
    const b = previousBudget(history);
    const pool = b ? matched.filter((x) => priceOf(x) <= b) : matched;
    return recommend(pool.length ? pool : matched, lang, t(lang,
      "হ্যাঁ, আছে! দেখুন তো এগুলো কেমন লাগে:",
      "Ha, ache! Dekhun to egulo kemon lage:",
      "Yes, we have that! See how these look:"));
  }
  if (has(q, "sosta", "সস্তা", "cheap", "kom dam", "কম দাম", "lowest"))
    return recommend([...catalog].sort((a, c) => priceOf(a) - priceOf(c)), lang,
      t(lang, "কম দামের মধ্যে সেরাগুলো:", "Kom damer moddhe seragulo:", "Best of the budget-friendly ones:"));
  if (has(q, "best", "সেরা", "sera", "popular", "জনপ্রিয়", "ki ki ache", "কী কী আছে", "dekhao", "দেখাও", "show"))
    return recommend([...catalog].sort((a, c) => c.rating - a.rating), lang,
      t(lang, "আমাদের সবচেয়ে পছন্দের পণ্যগুলো:", "Amader sobcheye pochonder product gulo:", "Our most loved products:"));

  // Unknown — clarify like a person, offer paths, never dump a list.
  return {
    text: t(lang,
      "বুঝলাম! একটু সাহায্য করুন — আপনি কি কোনো নির্দিষ্ট পণ্য খুঁজছেন, বাজেটের মধ্যে সাজেশন চান, নাকি অর্ডার/ওয়ারেন্টি নিয়ে জানতে চান?",
      "Bujhlam! Ektu help korun — apni ki kono specific product khujchen, budget er moddhe suggestion chan, naki order/warranty niye jante chan?",
      "Got it! Help me a little — are you looking for a specific product, suggestions within a budget, or help with an order/warranty?"),
    chips: QUICK_CHIPS,
    intent: "clarify",
  };
}

// Which suggested product does "eta / prothom ta / ditiyo ta" mean?
function referencedProduct(q: string, prev: Product[]): Product | null {
  if (!prev.length) return null;
  if (has(q, "prothom", "প্রথম", "first", "1st")) return prev[0];
  if (has(q, "ditiyo", "দ্বিতীয়", "second", "2nd")) return prev[1] ?? null;
  if (has(q, "tritiyo", "তৃতীয়", "third", "3rd")) return prev[2] ?? null;
  if (has(q, "eta", "এটা", "ota", "ওটা", "seta", "সেটা", "this one", "that one")) return prev[0];
  const named = prev.find((x) => q.includes(x.title.toLowerCase().split(" ")[0]));
  return named ?? null;
}

// Gift recipient → suitable products.
function giftPerson(q: string): { bn: string; banglish: string; en: string; ids: string[] } | null {
  if (has(q, "মা", "ma ", "maer", "mother", "mom", "ammu", "আম্মু"))
    return { bn: "মায়ের", banglish: "Ma er", en: "your mother", ids: ["electric-kettle", "pure-honey", "sylhet-tea", "bp-monitor"] };
  if (has(q, "বাবা", "baba", "father", "dad", "abbu", "আব্বু"))
    return { bn: "বাবার", banglish: "Baba er", en: "your father", ids: ["wallet-leather", "umbrella-auto", "bp-monitor", "pure-honey"] };
  if (has(q, "বন্ধু", "bondhu", "friend"))
    return { bn: "বন্ধুর", banglish: "Bondhur", en: "your friend", ids: ["earbuds-pro", "wallet-leather", "smartwatch-fit", "pure-honey"] };
  if (has(q, "বউ", "bou", "wife", "girlfriend", "স্ত্রী"))
    return { bn: "তার", banglish: "Tar", en: "her", ids: ["sunscreen-spf50", "pure-honey", "sylhet-tea", "desk-lamp"] };
  if (has(q, "বাচ্চা", "baccha", "baby", "শিশু", "ছেলে", "মেয়ে"))
    return { bn: "বাচ্চার", banglish: "Bacchar", en: "the baby", ids: ["diaper-pack", "baby-lotion", "feeding-bottle"] };
  if (has(q, "student", "ছাত্র", "পরীক্ষা", "exam", "study", "পড়াশোনা"))
    return { bn: "পড়াশোনার জন্য", banglish: "Porashonar jonno", en: "studying", ids: ["desk-lamp", "notebook-pack", "calculator"] };
  return null;
}
function giftPool(person: ReturnType<typeof giftPerson>, catalog: Product[]): Product[] {
  if (person) return person.ids.map((id) => catalog.find((x) => x.id === id)!).filter(Boolean);
  // Generic gift-worthy: well-rated, giftable price band.
  return catalog.filter((x) => x.rating >= 4.6 && priceOf(x) >= 350 && priceOf(x) <= 3000)
    .sort((a, b) => b.rating - a.rating);
}

export const QUICK_CHIPS = [
  "Assalamu alaikum",
  "Gift under 2500 taka",
  "Amar order kothay?",
  "What do you have for rain?",
  "Delivery charge koto?",
  "ওয়ারেন্টি চেক করব",
];
