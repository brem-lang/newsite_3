/**
 * Proof-of-payment images (TOPUP-PROOF-PLAN.md).
 *
 * The browser re-encodes every image before upload: scaled to 1600px on the long
 * side and saved as WebP (JPEG where WebP encoding isn't supported). That strips
 * EXIF data (GPS location, device) and turns a 3-10 MB phone photo into a few
 * hundred KB. The upload goes straight to the private "topup-proofs" bucket
 * through a one-time signed URL the server issues for a path it picks; the
 * server re-checks the file (size, magic bytes, hash) before attaching it.
 */
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabase";

export const PROOF_BUCKET = "topup-proofs";
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 1600;

class ProofError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** What the file picker offers. HEIC/HEIF is the iPhone camera format; it is converted like the rest. */
export const PROOF_ACCEPT =
  ".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif";

const HEIF_BRANDS = ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"];

/**
 * JPG, PNG, WebP or HEIC by the file's first bytes. The name and declared type are
 * ignored: both can be faked, and the picker's filter doesn't apply to dropped files.
 */
async function isAllowedImage(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = (from, to) => String.fromCharCode(...b.slice(from, to));
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);
  const webp = ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  const heif = ascii(4, 8) === "ftyp" && HEIF_BRANDS.includes(ascii(8, 12));
  return jpeg || png || webp || heif;
}

/** Decode with createImageBitmap, falling back to <img> (Safari decodes HEIC that way). */
async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new ProofError("proof_decode");
  } finally {
    URL.revokeObjectURL(url);
  }
}

const toBlob = (canvas, type, quality) =>
  new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));

/** File -> small WebP/JPEG Blob, or throws a ProofError with an i18n code. */
export async function compressProof(file) {
  if (!file) throw new ProofError("proof_not_image");
  if (file.size > MAX_INPUT_BYTES) throw new ProofError("proof_too_large");
  // An unreadable file (e.g. a cloud photo that isn't downloaded) is not "the wrong type".
  const allowed = await isAllowedImage(file).catch(() => {
    throw new ProofError("proof_decode");
  });
  if (!allowed) throw new ProofError("proof_not_image");

  const img = await decode(file);
  const w0 = img.width || img.naturalWidth;
  const h0 = img.height || img.naturalHeight;
  if (!w0 || !h0) throw new ProofError("proof_decode");
  const scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w0 * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // transparent PNGs become readable on white, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();

  for (const quality of [0.82, 0.7, 0.55]) {
    let blob = await toBlob(canvas, "image/webp", quality);
    // Browsers without a WebP encoder hand back PNG: use JPEG instead.
    if (!blob || blob.type !== "image/webp")
      blob = await toBlob(canvas, "image/jpeg", quality + 0.05);
    if (blob && blob.size <= MAX_OUTPUT_BYTES) return blob;
  }
  throw new ProofError("proof_too_large");
}

/**
 * Ask the server where to upload, then upload the Blob there.
 * `fn` is "topupProofUploadUrl" (member) or "topupReceiptUploadUrl" (staff).
 * Returns the storage path to send with the top-up / approval.
 */
export async function uploadProof(blob, fn, extra = {}) {
  let res;
  try {
    res = await base44.functions.invoke(fn, { content_type: blob.type, ...extra });
  } catch {
    throw new ProofError("proof_upload_failed");
  }
  const data = res?.data || {};
  if (data.error || !data.path || !data.token)
    throw new ProofError(data.error || "proof_upload_failed");
  // Signed upload: the token authorises this one path, no session needed.
  const { error } = await supabase.storage
    .from(PROOF_BUCKET)
    .uploadToSignedUrl(data.path, data.token, blob, { contentType: blob.type, upsert: false });
  if (error) throw new ProofError("proof_upload_failed");
  return data.path;
}

/** i18n text for proof error codes (client and server). */
export function proofErrorText(code, t) {
  const p = t.proof;
  const [key, arg] = String(code || "").split(":");
  switch (key) {
    case "proof_not_image":
    case "proof_invalid":
      return p.errNotImage;
    case "proof_too_large":
      return p.errTooLarge;
    case "proof_decode":
      return p.errDecode;
    case "proof_rate_limited":
      return p.errRateLimited;
    case "proof_already_used":
      return p.errUsed;
    case "proof_missing":
      return p.errMissing;
    case "proof_required":
      return p.required;
    case "received_proof_required":
      return t.admin.approvals.receivedRequired;
    case "proof_missing_member":
      return t.admin.approvals.memberProofMissing;
    case "too_many_pending":
      return p.tooManyPending.replace("{count}", arg || "3");
    default:
      return p.errUpload;
  }
}

export const isProofError = (code) =>
  /^(proof_|received_proof_|too_many_pending)/.test(String(code || ""));
