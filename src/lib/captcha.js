/**
 * Cloudflare Turnstile, the bot check on every sign-in, sign-up and email
 * request. base44Client asks for a token just before each of those calls, so
 * the forms themselves need no changes. Most people see nothing; if Cloudflare
 * wants a click, the box opens over the page.
 *
 * It never blocks by itself: with no site key (local development), or when no
 * token could be had, the call goes ahead without one and the login server
 * decides (GOTRUE_SECURITY_CAPTCHA_ENABLED). Turning that off is therefore
 * enough to switch the whole check off.
 */
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || "";
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const LOAD_TIMEOUT = 10_000;
const QUIET_TIMEOUT = 20_000; // nothing to click
const CLICK_TIMEOUT = 120_000; // waiting for the visitor

let loading = null;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = null; // the next attempt tries again
      reject(new Error("captcha_unavailable"));
    };
    const timer = setTimeout(fail, LOAD_TIMEOUT);
    script.src = SCRIPT;
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timer);
      if (window.turnstile) resolve(window.turnstile);
      else fail();
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** Load the script early, so pressing the button isn't what starts the download. */
export function warmCaptcha() {
  if (SITE_KEY && typeof window !== "undefined") loadTurnstile().catch(() => {});
}

/** A fresh token (each works once), or undefined when there is none. */
async function getToken() {
  if (!SITE_KEY || typeof window === "undefined") return undefined;
  let turnstile;
  try {
    turnstile = await loadTurnstile();
  } catch {
    return undefined;
  }
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    const box = document.createElement("div");
    // Above dialogs, which switch off clicks on the rest of the page.
    Object.assign(overlay.style, {
      position: "fixed", inset: "0", zIndex: "2147483000", display: "grid", placeItems: "center", pointerEvents: "none",
    });
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    let widget;
    let timer;
    const finish = (token) => {
      clearTimeout(timer);
      try {
        if (widget !== undefined) turnstile.remove(widget);
      } catch {
        // already gone
      }
      overlay.remove();
      resolve(token);
    };
    timer = setTimeout(finish, QUIET_TIMEOUT);
    try {
      widget = turnstile.render(box, {
        sitekey: SITE_KEY,
        appearance: "interaction-only",
        callback: finish,
        "error-callback": () => {
          finish();
          return true;
        },
        "timeout-callback": () => finish(),
        "unsupported-callback": () => finish(),
        "before-interactive-callback": () => {
          clearTimeout(timer);
          timer = setTimeout(finish, CLICK_TIMEOUT);
          overlay.style.pointerEvents = "auto";
          overlay.style.background = "rgba(0, 0, 0, 0.6)";
        },
      });
    } catch {
      finish();
    }
  });
}

/** The option Supabase auth calls take. */
export async function captchaOption() {
  const captchaToken = await getToken();
  return captchaToken ? { captchaToken } : {};
}

/** Swaps the login server's technical refusal for a message people can act on. */
export function captchaError(error) {
  // With no token at all the server answers with a general 500 that only its
  // text ties to the bot check.
  if (error?.code !== "captcha_failed" && !/captcha/i.test(error?.message || "")) return error;
  return Object.assign(new Error("We couldn't confirm you're not a robot. Refresh the page and try again."), {
    status: error.status,
    code: "captcha_failed",
  });
}
