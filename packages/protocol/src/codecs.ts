/**
 * Field encodings used by Tipsoi Prompt firmware.
 *
 * - User names travel as base64 of UTF-16LE text (seen in Tipsoi's own simulator).
 * - Card numbers travel as base64 of a little-endian unsigned integer in
 *   GetUserData/SetUserData, but as plain decimal in GetUserCardNo.
 *
 * Both are confirmed only against the vendor simulator so far; the decoders fall
 * back to the raw value rather than produce garbage if a device sends plain text.
 */

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F�]/u;

export function decodeUserName(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw || !BASE64.test(raw)) return raw;
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length === 0 || bytes.length % 2 !== 0) return raw;
  const text = bytes.toString("utf16le").replace(/\u0000+$/u, "");
  if (!text || CONTROL_CHARS.test(text)) return raw;
  return text;
}

export function encodeUserName(name: string): string {
  return Buffer.from(name, "utf16le").toString("base64");
}

/** Returns the card number as a decimal string, or null when no card is set. */
export function decodeCardNumber(value: string | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  if (BASE64.test(raw)) {
    const bytes = Buffer.from(raw, "base64");
    if (bytes.length > 0 && bytes.length <= 8) {
      let n = 0n;
      for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]!);
      return n === 0n ? null : n.toString();
    }
  }
  if (/^\d+$/.test(raw)) return raw.replace(/^0+(?=\d)/, "");
  return raw;
}

export function encodeCardNumber(card: string): string {
  if (!/^\d+$/.test(card)) throw new RangeError(`card number must be digits: ${card}`);
  let n = BigInt(card);
  const width = n <= 0xffff_ffffn ? 4 : 8;
  if (n >= 1n << 64n) throw new RangeError(`card number too large: ${card}`);
  const bytes = Buffer.alloc(width);
  for (let i = 0; i < width; i++) {
    bytes[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return bytes.toString("base64");
}

/** `Fingers` is a bit mask of enrolled finger slots 0-9. */
export function decodeFingerMask(value: string | undefined): number[] {
  const raw = (value ?? "").trim();
  if (!/^\d+$/.test(raw)) return [];
  const mask = Number(raw);
  const fingers: number[] = [];
  for (let i = 0; i < 10; i++) if (mask & (1 << i)) fingers.push(i);
  return fingers;
}
