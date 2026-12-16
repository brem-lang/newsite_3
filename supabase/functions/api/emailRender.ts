/**
 * Email builder renderer: turns a saved design (list of blocks) into the email
 * HTML and its plain-text version.
 *
 * Pure code with no imports, because two places run it: the `api` function
 * (what is sent) and the admin editor (the preview, through
 * src/lib/emailBlocks.js). Keep it that way, or the preview stops matching.
 *
 * Everything typed by staff is escaped. Text may use **bold**, *italic*,
 * [label](https://link) and personal fields: {{first_name|fallback}}.
 */

// deno-lint-ignore no-explicit-any
type Row = any;

export type EmailBlock = { id: string; type: string; [key: string]: unknown };
export type EmailDesign = {
  kind: string;
  key?: string | null;
  subject: string;
  preview_text: string;
  blocks: EmailBlock[];
  settings: { accent?: string };
};
export type EmailContext = {
  /** https://bidkita.ph, no trailing slash. */
  siteUrl: string;
  /** first_name, full_name, email, new_email */
  vars?: Record<string, string>;
  /** Rows for auction cards, by id. */
  auctions?: Record<string, Row>;
  /** Account emails: the code and the confirmation link. */
  code?: string;
  confirmUrl?: string;
  /** Announcements: the member's unsubscribe link, shown in the footer. */
  unsubscribeUrl?: string;
  /** Editor only: mark blocks for click-to-select and show empty ones. */
  preview?: boolean;
};

export const MAX_BLOCKS = 50;
export const MAX_DESIGN_BYTES = 100_000;
export const DEFAULT_ACCENT = "#efbd48";

/** What each account email can contain, and what it must contain to work. */
export const ACCOUNT_RULES: Record<string, { allowed: string[]; required: string[] }> = {
  confirmation: { allowed: ["code"], required: ["code"] },
  magic_link: { allowed: ["code", "confirm"], required: ["code"] },
  reauthentication: { allowed: ["code"], required: ["code"] },
  recovery: { allowed: ["confirm"], required: ["confirm"] },
  invite: { allowed: ["confirm"], required: ["confirm"] },
  email_change: { allowed: ["confirm"], required: ["confirm"] },
};

/** Width of the email's content, inside its side margins. */
const CONTENT_WIDTH = 496;

/** Every block, including those inside columns. Skips anything malformed. */
export function allBlocks(blocks: unknown): EmailBlock[] {
  const list = (v: unknown): EmailBlock[] => (Array.isArray(v) ? v.filter((b) => b && typeof b === "object") : []);
  return list(blocks).flatMap((b) => [b, ...columnsOf(b).flatMap((c) => list(c.blocks))]);
}

type Column = { id: string; width: number; blocks: EmailBlock[] };
const columnsOf = (b: EmailBlock): Column[] =>
  b.type === "columns" && Array.isArray(b["columns"]) ? b["columns"].filter((c: Row) => c && Array.isArray(c["blocks"])) : [];

const str = (v: unknown) => (v == null ? "" : String(v));

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * An absolute https link, or "" when the input isn't one. Site paths
 * ("/auctions") and local development addresses become links on siteUrl.
 */
export function safeUrl(input: unknown, siteUrl: string): string {
  const raw = str(input).trim();
  if (!raw || /[\s{}<>"'\\]/.test(raw)) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) return siteUrl + raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "";
  }
  if (/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return siteUrl + url.pathname + url.search;
  return url.protocol === "https:" && url.hostname.includes(".") ? url.href : "";
}

const FIELD = /\{\{\s*(first_name|full_name|email|new_email)\s*(?:\|([^{}]*))?\}\}/g;

/** Fill personal fields. `encode` is escapeHtml for HTML, identity for text. */
function fillFields(s: string, vars: Record<string, string>, encode: (v: string) => string) {
  return s.replace(FIELD, (_m, name: string, fallback?: string) => {
    const value = str(vars[name]).trim();
    return value ? encode(value) : str(fallback).trim();
  });
}

const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const emphasis = (s: string) =>
  s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

/** Staff text -> HTML. Field values go in last, so a member's name is never read as formatting. */
function richHtml(text: unknown, ctx: EmailContext) {
  // Links are set aside so emphasis can't touch a "*" inside an address.
  const links: string[] = [];
  const marked = str(text).split("\u0000").join("").replace(LINK, (whole, label: string, href: string) => {
    const url = safeUrl(href, ctx.siteUrl);
    if (!url) return whole;
    links.push(`<a href="${escapeHtml(url)}" style="color:#0e7490;">${emphasis(escapeHtml(label))}</a>`);
    return `\u0000${links.length - 1}\u0000`;
  });
  // Emphasis runs over the whole text, so **[a link](…)** is bold too.
  const html = emphasis(escapeHtml(marked))
    .split("\u0000")
    .map((part, i) => (i % 2 ? links[Number(part)] ?? "" : part))
    .join("")
    .replace(/\r?\n/g, "<br>");
  return fillFields(html, ctx.vars || {}, escapeHtml);
}

/** Staff text -> plain text. */
function richText(text: unknown, ctx: EmailContext) {
  const unmark = (s: string) => s.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/\*([^*\n]+)\*/g, "$1");
  const links: string[] = [];
  const marked = str(text).split("\u0000").join("").replace(LINK, (whole, label: string, href: string) => {
    const url = safeUrl(href, ctx.siteUrl);
    if (!url) return whole;
    links.push(`${unmark(label)} (${url})`);
    return `\u0000${links.length - 1}\u0000`;
  });
  const plain = unmark(marked)
    .split("\u0000")
    .map((part, i) => (i % 2 ? links[Number(part)] ?? "" : part))
    .join("");
  return fillFields(plain, ctx.vars || {}, (v) => v);
}

const oneLine = (v: unknown, ctx: EmailContext) =>
  fillFields(str(v), ctx.vars || {}, (x) => x).replace(/\s+/g, " ").trim();

const color = (v: unknown, fallback: string) => (/^#[0-9a-f]{6}$/i.test(str(v)) ? str(v) : fallback);
const align = (v: unknown) => (["left", "center", "right"].includes(str(v)) ? str(v) : "left");

/** Dark or light text, whichever reads better on the given background. */
function textOn(hex: string) {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.2 ? "#091220" : "#ffffff";
}

const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} (Philippine time)`;

function auctionFacts(a: Row): string[] {
  const facts: string[] = [];
  if (Number(a["market_price"]) > 0) facts.push(`Market price: ${money(Number(a["market_price"]))}`);
  facts.push(Number(a["entry_fee"]) > 0 ? `Entry: ${money(Number(a["entry_fee"]))}` : "Free entry");
  const start = a["scheduled_start_time"];
  if (a["status"] === "live" && a["end_time"]) facts.push(`Ends ${when(a["end_time"])}`);
  else if (a["status"] === "open" && start && new Date(start).getTime() > Date.now()) facts.push(`Starts ${when(start)}`);
  return facts;
}

type Piece = { html: string; text: string };

/**
 * One block, or null when it has nothing to show (e.g. an image with no
 * address). `room` is the width it has, in px: less inside a column.
 */
function renderBlock(b: EmailBlock, ctx: EmailContext, accent: string, room: number): Piece | null {
  const narrow = room < 260;
  const filled = (key: string) => str(b[key]).trim() !== "";
  const buttonHtml = (label: string, url: string) =>
    `<a href="${escapeHtml(url)}" style="display:inline-block;background:${accent};color:${textOn(accent)};font-size:${narrow ? 14 : 15}px;font-weight:700;text-decoration:none;padding:${narrow ? "12px 16px" : "14px 30px"};border-radius:10px;">${escapeHtml(oneLine(label, ctx))}</a>`;

  switch (b.type) {
    case "heading":
      if (!filled("text")) return null;
      return {
        html: `<h1 style="margin:0;font-size:${narrow ? 18 : 22}px;line-height:1.3;color:#0f172a;text-align:${align(b["align"])};">${richHtml(b["text"], ctx)}</h1>`,
        text: richText(b["text"], ctx),
      };
    case "text":
      if (!filled("text")) return null;
      return {
        html: `<p style="margin:0;font-size:15px;line-height:1.6;color:#334155;text-align:${align(b["align"])};">${richHtml(b["text"], ctx)}</p>`,
        text: richText(b["text"], ctx),
      };
    case "image": {
      const src = safeUrl(b["url"], ctx.siteUrl);
      if (!src) return null;
      const link = safeUrl(b["link"], ctx.siteUrl);
      const size = Math.round((room * Math.min(100, Math.max(10, Number(b["size"]) || 100))) / 100);
      const img = `<img src="${escapeHtml(src)}" width="${size}" alt="${escapeHtml(str(b["alt"]))}" style="display:inline-block;vertical-align:top;width:100%;max-width:${size}px;height:auto;border:0;border-radius:10px;">`;
      return {
        html: `<div style="text-align:${align(b["align"])};">${link ? `<a href="${escapeHtml(link)}" style="text-decoration:none;">${img}</a>` : img}</div>`,
        text: [str(b["alt"]).trim(), link].filter(Boolean).join(": "),
      };
    }
    case "button": {
      const url = safeUrl(b["url"], ctx.siteUrl);
      if (!url || !filled("label")) return null;
      return {
        html: `<div style="text-align:${align(b["align"])};">${buttonHtml(str(b["label"]), url)}</div>`,
        text: `${oneLine(b["label"], ctx)}: ${url}`,
      };
    }
    case "divider":
      return {
        html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid #e2e8f0;height:1px;line-height:1px;font-size:0;">&nbsp;</td></tr></table>`,
        text: "---",
      };
    case "spacer": {
      const size = Math.min(80, Math.max(4, Math.round(Number(b["size"]) || 16)));
      return { html: `<div style="height:${size}px;line-height:${size}px;font-size:0;">&nbsp;</div>`, text: "" };
    }
    case "auction": {
      const pad = narrow ? 12 : 20;
      const a = ctx.auctions?.[str(b["auction_id"])];
      if (!a) return null;
      const url = `${ctx.siteUrl}/auction/${encodeURIComponent(str(a["id"]))}`;
      const src = safeUrl(a["image_url"], ctx.siteUrl);
      const title = str(a["title"]);
      const facts = auctionFacts(a);
      const label = str(b["label"]).trim() || "View auction";
      const photo = src
        ? `<tr><td align="center" style="padding:16px 16px 0 16px;"><a href="${escapeHtml(url)}" style="text-decoration:none;"><img src="${escapeHtml(src)}" width="${Math.min(300, room - 34)}" alt="${escapeHtml(title)}" style="display:block;width:100%;max-width:300px;height:auto;border:0;border-radius:8px;"></a></td></tr>`
        : "";
      return {
        html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e2e8f0;border-radius:12px;">${photo}<tr><td align="center" style="padding:16px ${pad}px ${pad}px ${pad}px;"><p style="margin:0 0 6px 0;font-size:${narrow ? 15 : 17}px;line-height:1.4;font-weight:700;color:#0f172a;">${escapeHtml(title)}</p><p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#475569;">${facts.map(escapeHtml).join("<br>")}</p>${buttonHtml(label, url)}</td></tr></table>`,
        text: [title, ...facts, `${oneLine(label, ctx)}: ${url}`].join("\n"),
      };
    }
    case "discount": {
      if (!filled("badge") && !filled("title") && !filled("text")) return null;
      const url = safeUrl(b["url"], ctx.siteUrl);
      const hasButton = !!url && filled("label");
      const line = (key: string, style: string) =>
        filled(key) ? `<p style="margin:0 0 8px 0;${style}">${richHtml(b[key], ctx)}</p>` : "";
      return {
        html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#06101e;border-radius:12px;"><tr><td align="center" style="padding:${narrow ? "20px 12px" : "28px 24px"};">${line("badge", `font-size:${narrow ? 26 : 34}px;line-height:1.2;font-weight:800;color:${DEFAULT_ACCENT};`)}${line("title", "font-size:18px;line-height:1.4;font-weight:700;color:#ffffff;")}${line("text", "font-size:14px;line-height:1.6;color:#cbd5e1;")}${hasButton ? `<div style="padding-top:12px;">${buttonHtml(str(b["label"]), url)}</div>` : ""}</td></tr></table>`,
        text: [
          ...["badge", "title", "text"].filter(filled).map((key) => richText(b[key], ctx)),
          ...(hasButton ? [`${oneLine(b["label"], ctx)}: ${url}`] : []),
        ].join("\n"),
      };
    }
    case "code":
      if (!ctx.code) return null;
      return {
        html: `<div style="text-align:center;"><div style="display:inline-block;background:#06101e;border-radius:12px;padding:18px 24px;font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:${DEFAULT_ACCENT};">${escapeHtml(ctx.code)}</div></div>`,
        text: `Code: ${ctx.code}`,
      };
    case "confirm": {
      if (!ctx.confirmUrl) return null;
      const label = str(b["label"]).trim() || "Continue";
      const url = escapeHtml(ctx.confirmUrl);
      return {
        html: `<div style="text-align:center;">${buttonHtml(label, ctx.confirmUrl)}</div><p style="margin:16px 0 0 0;font-size:12px;line-height:1.6;color:#64748b;word-break:break-all;">Button not working? Paste this link into your browser:<br><a href="${url}" style="color:#0e7490;">${url}</a></p>`,
        text: `${oneLine(label, ctx)}: ${ctx.confirmUrl}`,
      };
    }
    default:
      return null;
  }
}

/** Space above or below a block, in px. */
const space = (b: EmailBlock, side: "above" | "below") => {
  const own = b[`space_${side}`];
  const value = own === "" || own == null ? NaN : Number(own);
  if (Number.isFinite(value)) return Math.min(80, Math.max(0, Math.round(value)));
  return b.type === "spacer" || b.type === "columns" ? 0 : 8;
};
const padding = (b: EmailBlock, sides: number) => `padding:${space(b, "above")}px ${sides}px ${space(b, "below")}px ${sides}px;`;

const TABLE = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">`;

/**
 * Columns side by side that stack on narrow screens. Each is an inline block
 * with a maximum width, so they wrap even in apps that ignore media queries;
 * Outlook on Windows, which ignores both, gets a table (the mso comments).
 */
function renderColumns(b: EmailBlock, ctx: EmailContext, accent: string): Piece | null {
  const columns = columnsOf(b);
  if (!columns.length || (!ctx.preview && !columns.some((c) => c.blocks.length))) return null;
  const total = columns.reduce((sum, c) => sum + (Number(c.width) || 0), 0) || 1;
  const valign = ["top", "middle", "bottom"].includes(str(b["valign"])) ? str(b["valign"]) : "top";
  const text: string[] = [];
  let left = CONTENT_WIDTH;
  const html = columns.map((c, i) => {
    const last = i === columns.length - 1;
    const width = last ? left : Math.round((CONTENT_WIDTH * (Number(c.width) || 0)) / total);
    left -= width;
    const [padLeft, padRight] = [i ? 8 : 0, last ? 0 : 8];
    const rows = c.blocks.map((child) => {
      if (child.type === "columns") return "";
      const piece = renderBlock(child, ctx, accent, width - padLeft - padRight);
      if (!piece && !ctx.preview) return "";
      if (piece?.text) text.push(piece.text);
      return `<tr><td${mark(child, ctx)} style="${padding(child, 0)}">${piece?.html ?? emptyHint(child)}</td></tr>`;
    }).join("");
    const body = rows || (ctx.preview
      ? `<tr><td style="padding:8px 0;"><div style="border:2px dashed #94a3b8;border-radius:10px;padding:28px 8px;text-align:center;font-size:13px;color:#64748b;">Drop here</div></td></tr>`
      : `<tr><td style="font-size:0;line-height:0;">&nbsp;</td></tr>`);
    const tag = ctx.preview ? ` data-column="${escapeHtml(str(c.id))}"` : "";
    return `<!--[if mso]><td width="${width}" valign="${valign}"><![endif]--><div class="bk-col"${tag} style="display:inline-block;width:100%;max-width:${width}px;vertical-align:${valign};">${TABLE}<tr><td class="bk-pad" style="padding:0 ${padRight}px 0 ${padLeft}px;">${TABLE}${body}</table></td></tr></table></div><!--[if mso]></td><![endif]-->`;
  }).join("");
  return {
    html: `<!--[if mso]><table role="presentation" width="${CONTENT_WIDTH}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->${html}<!--[if mso]></tr></table><![endif]-->`,
    text: text.join("\n\n"),
  };
}

const EMPTY_HINT: Record<string, string> = {
  heading: "Empty heading",
  text: "Empty text",
  image: "Choose an image",
  button: "This button needs a label and a link",
  auction: "Choose an auction",
  discount: "Empty discount banner",
};

const emptyHint = (b: EmailBlock) =>
  `<div style="border:1px dashed #94a3b8;border-radius:10px;padding:18px 8px;text-align:center;font-size:13px;color:#64748b;">${EMPTY_HINT[b.type] || "Unknown block"}</div>`;
const mark = (b: EmailBlock, ctx: EmailContext) => (ctx.preview ? ` data-block="${escapeHtml(str(b.id))}"` : "");

/** Same frame as the fixed layout in mailer.ts and public/email-templates/. */
export function renderEmail(design: EmailDesign, ctx: EmailContext): { subject: string; html: string; text: string } {
  const accent = color(design.settings?.accent, DEFAULT_ACCENT);
  const subject = oneLine(design.subject, ctx);
  const text: string[] = [];
  const rows = (design.blocks || []).map((b) => {
    const piece = b.type === "columns" ? renderColumns(b, ctx, accent) : renderBlock(b, ctx, accent, CONTENT_WIDTH);
    if (!piece && !ctx.preview) return "";
    if (piece?.text) text.push(piece.text);
    // font-size:0 stops gaps between the inline-block columns.
    const style = `${padding(b, 32)}${b.type === "columns" ? "font-size:0;" : ""}`;
    return `<tr><td${mark(b, ctx)} style="${style}">${piece?.html ?? emptyHint(b)}</td></tr>`;
  });
  if (ctx.preview && !rows.length) {
    rows.push(`<tr><td style="padding:8px 32px;"><div data-empty style="border:2px dashed #94a3b8;border-radius:12px;padding:48px 18px;text-align:center;font-size:15px;color:#64748b;">Drag a component here</div></td></tr>`);
  }
  const site = escapeHtml(ctx.siteUrl);
  const unsubscribe = ctx.unsubscribeUrl
    ? `<br>You get this because you turned on offers and news. <a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#0e7490;">Unsubscribe</a>`
    : "";
  const gap = `<tr><td style="height:24px;line-height:24px;font-size:0;">&nbsp;</td></tr>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(subject)}</title><style>@media (max-width:600px){.bk-col{max-width:100%!important}.bk-pad{padding-left:0!important;padding-right:0!important}}</style></head>
<body style="margin:0;padding:0;background:#eef1f5;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(oneLine(design.preview_text, ctx))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef1f5;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:#06101e;padding:22px 32px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="vertical-align:middle;padding-right:12px;"><img src="${site}/favicon.png" width="36" height="36" alt="" style="display:block;border:0;border-radius:8px;"></td><td style="vertical-align:middle;font-size:20px;font-weight:700;color:#efbd48;">BidKita</td></tr></table></td></tr>
${gap}
${rows.join("\n")}
${gap}
<tr><td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 32px;font-size:12px;line-height:1.6;color:#64748b;">Sent by <a href="${site}" style="color:#0e7490;text-decoration:none;">BidKita</a>. This is an automated message, so replies aren't monitored.${unsubscribe}</td></tr>
</table></td></tr></table>
</body></html>`;
  return {
    subject,
    html,
    text: `${text.join("\n\n")}\n\n--\nSent by BidKita (${ctx.siteUrl}). Replies aren't monitored.${ctx.unsubscribeUrl ? `\nYou get this because you turned on offers and news. Unsubscribe: ${ctx.unsubscribeUrl}` : ""}`,
  };
}

/** What still has to be fixed before this design can go out, in plain words. */
export function designProblems(design: EmailDesign, ctx: EmailContext): string[] {
  const problems: string[] = [];
  const blocks = allBlocks(design.blocks);
  const valid = (v: unknown) => !!safeUrl(v, ctx.siteUrl);
  if (!str(design.subject).trim()) problems.push("Add a subject.");
  if (!blocks.length) problems.push("Add at least one block.");
  for (const b of blocks) {
    const has = (key: string) => str(b[key]).trim() !== "";
    if (b.type === "button" && !has("label")) problems.push("A button has no label.");
    if (b.type === "button" && !valid(b["url"])) problems.push("A button needs an https:// link or a site path such as /auctions.");
    if (b.type === "image" && !valid(b["url"])) problems.push("An image block has no valid image.");
    if (b.type === "image" && has("link") && !valid(b["link"])) problems.push("An image has a link that isn't valid.");
    if (b.type === "auction" && !ctx.auctions?.[str(b["auction_id"])]) problems.push("An auction card has no auction, or it was deleted.");
    if (columnsOf(b).some((c) => !c.blocks.length)) problems.push("A column is empty. Drop something in it, or use fewer columns.");
    if (b.type === "discount" && has("label") && !valid(b["url"])) problems.push("A discount banner's button needs a valid link.");
  }
  if (design.kind === "account") {
    for (const type of ACCOUNT_RULES[str(design.key)]?.required || []) {
      if (!blocks.some((b) => b.type === type)) {
        problems.push(type === "code" ? "This email must contain the code." : "This email must contain the confirm button.");
      }
    }
  }
  return [...new Set(problems)];
}
