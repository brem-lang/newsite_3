// D-12: add a Content-Security-Policy <meta> tag to the built HTML shell.
//
// Runs after `vite build` (see package.json "build"). The shell has a few small
// inline scripts written by TanStack Router (scroll restoration, hydration
// bootstrap). Their exact text can change with a router update, so their
// SHA-256 hashes are computed here on every build instead of being hard-coded.
// No other inline script can run.
//
// Headers that a <meta> tag cannot carry (frame-ancestors, X-Frame-Options,
// HSTS, nosniff, Referrer-Policy) are set in public_html/.htaccess.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "vite";

const SHELL = "dist/client/_shell.html";

const env = loadEnv("production", process.cwd(), "");
const api = new URL(env["VITE_SUPABASE_URL"] || "https://bidkita.com");
const apiOrigin = api.origin;
const realtimeOrigin = `wss://${api.host}`;

let html = readFileSync(SHELL, "utf8");
if (html.includes('http-equiv="Content-Security-Policy"')) {
  throw new Error(`${SHELL} already has a CSP tag`);
}

// Inline scripts only: <script> with no src attribute.
const hashes = [];
for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
  if (!m[1]) continue;
  // TanStack's bootstrap script has NUL characters in its route ids. The HTML
  // parser turns each NUL into U+FFFD before the browser hashes the script, so
  // hash the text the way the browser sees it.
  const text = m[1].replace(/\0/g, "\uFFFD");
  hashes.push(`'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`);
}

const policy = [
  "default-src 'self'",
  // Cloudflare injects its Web Analytics beacon into every page it proxies.
  // connect.facebook.net: the Meta Pixel (src/lib/metaPixel.js).
  // challenges.cloudflare.com: the Turnstile bot check (src/lib/captcha.js).
  `script-src 'self' ${hashes.join(" ")} https://static.cloudflareinsights.com https://connect.facebook.net https://challenges.cloudflare.com`,
  // Radix, sonner and React style props inject inline styles.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  // Auction and brand images are URLs pasted by admins, from any https host.
  "img-src 'self' data: blob: https:",
  // Supabase API + realtime, the country lookups (src/lib/countries.js,
  // src/lib/useSignupGeo.js), the Cloudflare beacon's reports and the Meta
  // Pixel's event reports.
  `connect-src 'self' ${apiOrigin} ${realtimeOrigin} https://ipapi.co https://ipwho.is https://get.geojs.io https://cloudflareinsights.com https://www.facebook.com https://connect.facebook.net`,
  "manifest-src 'self'",
  "worker-src 'self' blob:",
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

// Right after <head>, so it governs every resource the page loads.
const tag = `<meta http-equiv="Content-Security-Policy" content="${policy}"/>`;
if (!/<head>/.test(html)) throw new Error(`${SHELL}: no <head> tag`);
html = html.replace("<head>", `<head>${tag}`);
writeFileSync(SHELL, html);

console.log(`[csp] ${SHELL}: policy added, ${hashes.length} inline script hash(es)`);
