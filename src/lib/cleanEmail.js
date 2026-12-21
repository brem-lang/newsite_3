// Phone keyboards, other-language keyboards and copy-paste can put a dot
// lookalike (Arabic "۔", full-width "．", ideographic "。"...) or an invisible
// character into an email address. It looks right, but the browser blocks the
// form ("A part followed by '@' should not contain the symbol '.'") and the
// server would not find the account. Email inputs run their value through this.
const DOTS = /[。．｡۔․‧・﹒܁܂·]/g;
// Spaces, control characters and every invisible formatting character. That
// includes the text-direction marks (U+202A-202E, U+2066-2069, U+061C) that get
// copied along with an email from Arabic text.
const INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const AT = /[＠﹫]/g;

/** Plain-ASCII email text: dot/at lookalikes mapped, spaces and invisible characters removed. */
export const cleanEmail = (value = "") =>
  String(value).normalize("NFKC").replace(DOTS, ".").replace(AT, "@").replace(INVISIBLE, "");
