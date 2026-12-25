import { Response } from "express";

// Small validation helpers shared by routes. Every checker returns a clean
// value or null; routes answer 400 with a clear message. Never trust the
// client: types, lengths and ranges are all checked on the server.

export function badRequest(res: Response, error: string) {
  return res.status(400).json({ error });
}

/** Trimmed string within [min, max] length, or null. Strips control chars. */
export function cleanString(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return clean.length >= min && clean.length <= max ? clean : null;
}

/** Finite number within [min, max], or null. Rejects "12abc", NaN, Infinity. */
export function cleanNumber(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** Whole number within [min, max], or null. */
export function cleanInt(value: unknown, min: number, max: number): number | null {
  const n = cleanNumber(value, min, max);
  return n !== null && Number.isInteger(n) ? n : null;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Bangladeshi mobile: 01XXXXXXXXX, optionally +880 / 880 prefix.
export const BD_PHONE_RE = /^(?:\+?880)?01[3-9]\d{8}$/;

export function cleanEmail(value: unknown): string | null {
  const email = cleanString(value, 5, 254)?.toLowerCase();
  return email && EMAIL_RE.test(email) ? email : null;
}

export function cleanPhone(value: unknown): string | null {
  const phone = cleanString(value, 11, 14)?.replace(/[\s-]/g, "");
  return phone && BD_PHONE_RE.test(phone) ? phone : null;
}

/** http(s) URL up to 500 chars, or null. Blocks javascript:/data: tricks. */
export function cleanUrl(value: unknown): string | null {
  const url = cleanString(value, 8, 500);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
