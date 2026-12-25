// Coupons + delivery zones — types and demo seed data.
// Admin can add/delete these from the dashboard; seeds are only for preview.

export type CouponType = "PERCENT" | "FLAT" | "FREE_DELIVERY";

export interface Coupon {
  code: string; // always stored UPPERCASE, e.g. "WELCOME10"
  type: CouponType;
  value: number; // percent (10 = 10%) or flat taka; 0 for FREE_DELIVERY
  minOrder: number; // minimum subtotal (৳) to use the coupon
  expiresAt?: string; // ISO date; empty = no expiry
  active: boolean;
  description?: string;
}

export interface DeliveryZone {
  id: string;
  name: string;
  charge: number; // delivery charge in ৳
  freeAbove: number | null; // subtotal (৳) at/above which delivery is free; null = never
}

// Demo coupons (documented in README). Change/remove before real launch.
export const SEED_COUPONS: Coupon[] = [
  {
    code: "WELCOME10",
    type: "PERCENT",
    value: 10,
    minOrder: 500,
    active: true,
    description: "নতুন customer-এর জন্য 10% ছাড় (সর্বনিম্ন অর্ডার ৳500)",
  },
  {
    code: "FREEDEL",
    type: "FREE_DELIVERY",
    value: 0,
    minOrder: 1000,
    active: true,
    description: "Free delivery (সর্বনিম্ন অর্ডার ৳1,000)",
  },
];

export const SEED_ZONES: DeliveryZone[] = [
  { id: "dhaka", name: "Dhaka / ঢাকা", charge: 60, freeAbove: 2000 },
  { id: "chattogram", name: "Chattogram / চট্টগ্রাম", charge: 100, freeAbove: 3000 },
  { id: "sylhet-moulvibazar", name: "Sylhet / Moulvibazar — সিলেট / মৌলভীবাজার", charge: 80, freeAbove: 2500 },
  { id: "other", name: "Other districts / অন্যান্য জেলা", charge: 120, freeAbove: 3000 },
];

// Pure validation — shared logic for POST /api/coupons/validate.
// Returns the discount so the client never has to guess amounts.
export function validateCoupon(coupon: Coupon | null, subtotal: number) {
  if (!coupon) return { valid: false, error: "Coupon not found" } as const;
  if (!coupon.active) return { valid: false, error: "Coupon is not active" } as const;
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now())
    return { valid: false, error: "Coupon has expired" } as const;
  if (subtotal < coupon.minOrder)
    return {
      valid: false,
      error: `Minimum order ৳${coupon.minOrder} required for ${coupon.code}`,
    } as const;

  const discount =
    coupon.type === "PERCENT"
      ? Math.round((subtotal * coupon.value) / 100)
      : coupon.type === "FLAT"
        ? Math.min(coupon.value, subtotal)
        : 0;
  return {
    valid: true,
    coupon,
    discount,
    freeDelivery: coupon.type === "FREE_DELIVERY",
  } as const;
}

// Delivery charge for a zone: free when subtotal reaches freeAbove.
export function deliveryCharge(zone: DeliveryZone, subtotal: number) {
  if (zone.freeAbove !== null && subtotal >= zone.freeAbove) return 0;
  return zone.charge;
}
