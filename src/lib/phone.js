import { DIAL_CODES } from "@/lib/countries";

// Longest first, so "+971..." is never read as a shorter code.
const CODES = [...new Set(Object.values(DIAL_CODES))].sort((a, b) => b.length - a.length);

/**
 * Free-text phone -> the stored "+63 9171234567" format, or null when it is
 * not a number with a supported country code.
 */
export function normalizePhone(raw) {
  const value = `${raw || ""}`.trim();
  if (!value.startsWith("+")) return null;
  const digits = `+${value.replace(/\D/g, "")}`;
  const code = CODES.find((c) => digits.startsWith(c));
  if (!code) return null;
  const number = digits.slice(code.length);
  return number.length >= 6 && digits.length <= 17 ? `${code} ${number}` : null;
}

/** True when a profile save failed because another account has the number. */
export const isPhoneTaken = (error) =>
  error?.code === "23505" && /profiles_phone_key_uniq/.test(error?.message || "");
