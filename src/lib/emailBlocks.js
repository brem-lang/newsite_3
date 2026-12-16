import { columnsBlock, newColumn, newId } from "./emailLayout";
import { CalendarClock, CodeXml, Columns2, Gavel, Heading1, Image, Minus, MousePointerClick, MoveVertical, Tag, Type, UserCheck } from "lucide-react";

// The same renderer the server sends with, so the preview matches the email.
export {
  ACCOUNT_RULES, allBlocks, DEFAULT_ACCENT, MAX_BLOCKS, designProblems, renderEmail,
} from "../../supabase/functions/api/emailRender.ts";

/**
 * Blocks of the email builder: label, icon and the values a new one starts
 * with. `account: true` blocks exist only in account emails, and only where
 * ACCOUNT_RULES allows them. Their HTML lives in emailRender.ts.
 */
export const BLOCK_TYPES = {
  heading: { label: "Heading", icon: Heading1, defaults: { text: "Heading", align: "left" } },
  text: { label: "Text", icon: Type, defaults: { text: "Write your message here.", align: "left" } },
  image: { label: "Image", icon: Image, defaults: { url: "", alt: "", link: "", size: 100, align: "center" } },
  button: { label: "Button", icon: MousePointerClick, defaults: { label: "View auctions", url: "/auctions", align: "center" } },
  auction: { label: "Auction card", icon: Gavel, defaults: { auction_id: "", label: "View auction" } },
  discount: {
    label: "Discount banner",
    icon: Tag,
    defaults: { badge: "20% OFF", title: "Describe your offer", text: "Say when it ends and who it's for.", label: "View auctions", url: "/auctions" },
  },
  columns: { label: "Columns", icon: Columns2, defaults: {} },
  divider: { label: "Divider", icon: Minus, defaults: {} },
  spacer: { label: "Space", icon: MoveVertical, defaults: { size: 24 } },
  code: { label: "Code", icon: CodeXml, defaults: {}, account: true },
  confirm: { label: "Confirm button", icon: UserCheck, defaults: { label: "Continue" }, account: true },
};

export const newBlock = (type, values = {}) =>
  type === "columns"
    ? columnsBlock([newColumn(), newColumn()])
    : { id: newId(), type, ...BLOCK_TYPES[type]?.defaults, ...values };

/** One line naming a block in the list. */
export function blockSummary(block, auctions = {}) {
  if (block.type === "auction") return auctions[block.auction_id]?.title || "No auction chosen";
  if (block.type === "columns") return `${block.columns.length} columns`;
  if (block.type === "spacer") return `${block.size || 16} px`;
  if (block.type === "image") return block.alt || (block.url ? "" : "No image chosen");
  return String(block.badge || block.text || block.label || "").replace(/\s+/g, " ").slice(0, 80);
}

/** Personal fields staff can insert, with the sample shown in the preview. */
export const PERSONAL_FIELDS = [
  { name: "first_name", label: "First name", insert: "{{first_name|there}}", sample: "Maria" },
  { name: "full_name", label: "Full name", insert: "{{full_name|there}}", sample: "Maria Santos", announcementOnly: true },
  { name: "email", label: "Email", insert: "{{email}}", sample: "maria@example.com" },
  { name: "new_email", label: "New email", insert: "{{new_email}}", sample: "maria.new@example.com", only: "email_change" },
];

export const SAMPLE_VARS = Object.fromEntries(PERSONAL_FIELDS.map((f) => [f.name, f.sample]));

const design = (name, subject, preview_text, blocks) => () => ({
  kind: "announcement",
  key: null,
  name,
  subject,
  preview_text,
  settings: {},
  blocks: blocks.map(([type, values]) => newBlock(type, values)),
});

/** Starting points for a new announcement. */
export const STARTERS = [
  {
    id: "discount",
    label: "Discount",
    icon: Tag,
    create: design("New discount", "A special offer from BidKita", "See what's on offer.", [
      ["discount", {}],
      ["text", { text: "Hi {{first_name|there}},\nTell members what the offer is, when it ends and how to take part." }],
    ]),
  },
  {
    id: "auction",
    label: "New auction",
    icon: CalendarClock,
    create: design("New auction", "A new auction is on BidKita", "Take a look before it starts.", [
      ["heading", { text: "A new auction is here" }],
      ["text", { text: "Hi {{first_name|there}},\nWe've just added a new item. Have a look and join in." }],
      ["auction", {}],
    ]),
  },
  {
    id: "news",
    label: "General news",
    icon: Type,
    create: design("New announcement", "News from BidKita", "", [
      ["heading", { text: "News from BidKita" }],
      ["text", { text: "Hi {{first_name|there}},\nWrite your news here." }],
      ["button", {}],
    ]),
  },
  { id: "blank", label: "Blank", icon: Minus, create: design("New announcement", "", "", []) },
];
