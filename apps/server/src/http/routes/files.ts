import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { employeeDocuments, employeePhotos, employees } from "../../db/schema.js";
import { audit, currentUser, EVERYONE, HttpError, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const docParams = idParams.extend({ docId: z.coerce.number().int().positive() });

const PHOTO_MAX = 2 * 1024 * 1024;
const DOC_MAX = 8 * 1024 * 1024;
const base64 = z.string().max(Math.ceil((DOC_MAX * 4) / 3) + 8).regex(/^[A-Za-z0-9+/]*={0,2}$/, "The file is not valid base64.");

const photoBody = z.object({ data: base64 }).strict();
const docBody = z
  .object({
    name: z.string().trim().min(1).max(150),
    data: base64,
  })
  .strict();

/** What a file really is, from its first bytes. Never trust the name or the browser's claim. */
export function sniffType(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  // Word, Excel and other Office files are zip archives.
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return "application/zip";
  return null;
}

const DOC_TYPES: Record<string, string> = {
  "image/jpeg": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "application/pdf": "application/pdf",
  "application/zip": "application/octet-stream",
};

function sendFile(reply: FastifyReply, mime: string, data: Buffer, filename?: string) {
  reply.header("Content-Type", mime);
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Cache-Control", "private, max-age=300");
  // Nothing uploaded runs as a page on this site.
  reply.header("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  if (filename) reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  return reply.send(data);
}

async function requireEmployee(ctx: AppContext, id: number) {
  const [emp] = await ctx.db.select({ id: employees.id }).from(employees).where(eq(employees.id, id));
  if (!emp) throw notFound("Employee");
}

/** Employee photos and documents (certificates, NID copies, contracts). */
export function registerFiles(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const staff = { preHandler: requireRole(EVERYONE) };

  app.get("/api/employees/:id/photo", staff, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const [photo] = await db.select().from(employeePhotos).where(eq(employeePhotos.employeeId, id));
    if (!photo) throw notFound("Photo");
    return sendFile(reply, photo.mime, photo.data);
  });

  app.put("/api/employees/:id/photo", { ...staff, bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const { id } = idParams.parse(req.params);
    await requireEmployee(ctx, id);
    const data = Buffer.from(photoBody.parse(req.body).data, "base64");
    if (data.length > PHOTO_MAX) throw new HttpError(400, "The photo must be 2 MB or smaller.");
    const mime = sniffType(data);
    if (!mime?.startsWith("image/")) throw new HttpError(400, "Upload a JPEG, PNG or WebP photo.");
    await db
      .insert(employeePhotos)
      .values({ employeeId: id, mime, data })
      .onConflictDoUpdate({ target: employeePhotos.employeeId, set: { mime, data, updatedAt: new Date() } });
    await audit(ctx, currentUser(req), "employee.photo", "employee", id, { bytes: data.length });
    return { ok: true };
  });

  app.delete("/api/employees/:id/photo", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    await db.delete(employeePhotos).where(eq(employeePhotos.employeeId, id));
    await audit(ctx, currentUser(req), "employee.photo_delete", "employee", id);
    return { ok: true };
  });

  app.get("/api/employees/:id/documents", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    return db
      .select({
        id: employeeDocuments.id,
        name: employeeDocuments.name,
        mime: employeeDocuments.mime,
        size: employeeDocuments.size,
        uploadedBy: employeeDocuments.uploadedBy,
        createdAt: employeeDocuments.createdAt,
      })
      .from(employeeDocuments)
      .where(eq(employeeDocuments.employeeId, id))
      .orderBy(desc(employeeDocuments.createdAt));
  });

  app.post("/api/employees/:id/documents", { ...staff, bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const { id } = idParams.parse(req.params);
    await requireEmployee(ctx, id);
    const body = docBody.parse(req.body);
    const data = Buffer.from(body.data, "base64");
    if (data.length === 0) throw new HttpError(400, "The file is empty.");
    if (data.length > DOC_MAX) throw new HttpError(400, "Documents must be 8 MB or smaller.");
    const sniffed = sniffType(data);
    const mime = sniffed ? DOC_TYPES[sniffed] : undefined;
    if (!mime) throw new HttpError(400, "Upload a PDF, a photo (JPEG, PNG, WebP) or an Office file (Word, Excel).");
    const me = currentUser(req);
    const [row] = await db
      .insert(employeeDocuments)
      .values({ employeeId: id, name: body.name, mime, size: data.length, data, uploadedBy: me.name })
      .returning({ id: employeeDocuments.id });
    await audit(ctx, me, "employee.document", "employee", id, { name: body.name, bytes: data.length });
    return row;
  });

  app.get("/api/employees/:id/documents/:docId", staff, async (req, reply) => {
    const { id, docId } = docParams.parse(req.params);
    const [doc] = await db
      .select()
      .from(employeeDocuments)
      .where(and(eq(employeeDocuments.id, docId), eq(employeeDocuments.employeeId, id)));
    if (!doc) throw notFound("Document");
    return sendFile(reply, doc.mime, doc.data, doc.name);
  });

  app.delete("/api/employees/:id/documents/:docId", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { id, docId } = docParams.parse(req.params);
    const [doc] = await db
      .delete(employeeDocuments)
      .where(and(eq(employeeDocuments.id, docId), eq(employeeDocuments.employeeId, id)))
      .returning({ name: employeeDocuments.name });
    if (!doc) throw notFound("Document");
    await audit(ctx, currentUser(req), "employee.document_delete", "employee", id, { name: doc.name });
    return { ok: true };
  });
}
