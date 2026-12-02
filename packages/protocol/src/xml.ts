import { XMLParser } from "fast-xml-parser";

/** A protocol message flattened to tag -> text. Every Tipsoi message is a flat <Message>. */
export type XmlFields = Record<string, string>;

export type OutgoingFields = Record<string, string | number | boolean | null | undefined>;

export class ProtocolError extends Error {
  override name = "ProtocolError";
}

const parser = new XMLParser({
  ignoreAttributes: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: true,
});

const TAG_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Parse one device message. Values are trimmed because the vendor documentation
 * (and some firmware) pads values, e.g. `<Response> SetUserData </Response>`.
 */
export function parseMessage(raw: string): XmlFields {
  const cleaned = raw.replace(/[​﻿]/g, "").trim();
  let doc: unknown;
  try {
    doc = parser.parse(cleaned, true);
  } catch (err) {
    throw new ProtocolError(`invalid XML: ${(err as Error).message}`);
  }
  const message = (doc as { Message?: unknown } | null)?.Message;
  if (message === undefined || message === null || typeof message !== "object") {
    throw new ProtocolError("missing <Message> root element");
  }

  const fields: XmlFields = {};
  for (const [tag, value] of Object.entries(message as Record<string, unknown>)) {
    // A repeated tag is not part of the protocol; keep the last value rather than fail.
    const scalar = Array.isArray(value) ? value[value.length - 1] : value;
    fields[tag] = scalar === null || scalar === undefined || typeof scalar === "object" ? "" : String(scalar).trim();
  }
  return fields;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Build a message. Fields whose value is undefined are left out; null becomes an empty tag. */
export function buildMessage(fields: OutgoingFields): string {
  let body = "";
  for (const [tag, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!TAG_NAME.test(tag)) throw new ProtocolError(`invalid tag name: ${tag}`);
    const text = value === null ? "" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
    body += `<${tag}>${escapeXml(text)}</${tag}>`;
  }
  return `<?xml version="1.0"?><Message>${body}</Message>`;
}

export function yesNo(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "yes";
}
