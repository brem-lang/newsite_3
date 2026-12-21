/**
 * The one password rule for the whole site. The same rule is enforced by the
 * api function (checkNewPassword in handlers.ts) and by the login server
 * (GOTRUE_PASSWORD_* settings), which also refuses passwords found in known
 * data leaks. Change all three together.
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;

// No look-alike characters (0/O, 1/l/I) so it can be read out to someone.
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz";
const DIGITS = "23456789";

/** What the checklist under a password box shows. The login server counts only A-Z as letters. */
export function passwordChecks(password) {
  return {
    length: password.length >= PASSWORD_MIN,
    letter: /[A-Za-z]/.test(password),
    number: /[0-9]/.test(password),
  };
}

/** A code from t.authp.pwErrors, or null when the password is fine. */
export function passwordProblem(password, email = "") {
  const checks = passwordChecks(password);
  if (!checks.length) return "password_too_short";
  // The limit is in bytes: accented letters and emoji take more than one.
  if (new TextEncoder().encode(password).length > PASSWORD_MAX) return "password_too_long";
  if (!checks.letter || !checks.number) return "password_needs_letter_number";
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return "password_is_email";
  return null;
}

/** The same codes for an error from the login server, or null if it isn't about the password. */
export function passwordRejection(error) {
  if (error?.code === "same_password") return "password_unchanged";
  if (error?.code !== "weak_password") return null;
  const reasons = error.reasons || [];
  if (reasons.includes("length")) return "password_too_short";
  if (reasons.includes("characters")) return "password_needs_letter_number";
  return "password_leaked";
}

function pick(chars) {
  // Skip the uneven tail so every character is equally likely.
  const limit = Math.floor(256 / chars.length) * chars.length;
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte); while (byte[0] >= limit);
  return chars[byte[0] % chars.length];
}

/** A random password that always meets the rule. */
export function generatePassword(length = 12) {
  let password;
  do password = Array.from({ length }, () => pick(LETTERS + DIGITS)).join("");
  while (passwordProblem(password));
  return password;
}
