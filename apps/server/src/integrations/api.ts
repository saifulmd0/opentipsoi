/**
 * The public API for other software: REST under /api/v1, an MCP server at /mcp for AI
 * agents, and the OpenAPI description at /api/v1/openapi.json. All three are made from
 * OPERATIONS and use the same API keys (Authorization: Bearer otk_…).
 */

import { timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthUser } from "../auth/sessions.js";
import { apiKeys, API_SCOPES, companySettings, type ApiScope } from "../db/schema.js";
import { HttpError, type AppContext } from "../http/context.js";
import { APP_VERSION } from "../version.js";
import { EVENT_CATALOG, EVENT_TYPES, SCOPE_INFO } from "./events.js";
import { OPERATIONS, type ApiAuth, type Operation } from "./operations.js";
import { API_KEY_PREFIX, sha256 } from "./service.js";

declare module "fastify" {
  interface FastifyRequest {
    apiAuth: ApiAuth | null;
  }
}

/** Requests per minute for one key. */
export const RATE_LIMIT = 600;

const PUBLIC_PATHS = new Set(["/api/v1/openapi.json"]);

function sameSecret(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const keyUser = (name: string, apiKeyId?: number): AuthUser => ({
  id: 0,
  email: "api-key",
  name,
  role: "owner",
  mustChangePassword: false,
  isApiKey: true,
  apiKeyId,
  employeeId: null,
});

/** The OpenAPI and MCP form of an operation's input. */
function jsonSchema(schema: z.ZodType) {
  const s = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export function registerIntegrationApi(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const windows = new Map<string, { start: number; count: number }>();
  const lastUseWritten = new Map<number, number>();

  app.decorateRequest("apiAuth", null);

  async function authenticate(req: FastifyRequest): Promise<ApiAuth | null> {
    const header = req.headers.authorization ?? "";
    const token = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, "").trim() : "";
    if (!token) return null;
    if (sameSecret(token, ctx.adminToken)) return { user: keyUser("API key"), scopes: new Set(API_SCOPES), keyId: null };
    if (!token.startsWith(API_KEY_PREFIX) || token.length > 100) return null;
    const [key] = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.tokenHash, sha256(token)), isNull(apiKeys.revokedAt)));
    if (!key) return null;
    // Remember when it was last used, at most once a minute per key.
    if (Date.now() - (lastUseWritten.get(key.id) ?? 0) > 60_000) {
      lastUseWritten.set(key.id, Date.now());
      void db.update(apiKeys).set({ lastUsedAt: new Date(), lastUsedIp: req.ip }).where(eq(apiKeys.id, key.id)).catch(() => undefined);
    }
    const scopes = new Set(key.scopes.filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s)));
    return { user: keyUser(`API key: ${key.name}`, key.id), scopes, keyId: key.id };
  }

  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (PUBLIC_PATHS.has(path)) return;
    const auth = await authenticate(req);
    if (!auth) {
      reply.header("www-authenticate", 'Bearer realm="OpenTipsoi"');
      const sent = !!req.headers.authorization;
      return reply.code(401).send({
        error: sent ? "This API key is not valid or was revoked." : "Send an API key: Authorization: Bearer otk_… (make one in Settings → Integrations).",
        code: sent ? "invalid_key" : "no_key",
      });
    }
    // A fixed one-minute window per key.
    const id = auth.keyId === null ? "admin" : String(auth.keyId);
    const now = Date.now();
    let w = windows.get(id);
    if (!w || now - w.start >= 60_000) windows.set(id, (w = { start: now, count: 0 }));
    w.count++;
    const reset = Math.ceil((w.start + 60_000 - now) / 1000);
    reply.header("x-ratelimit-limit", RATE_LIMIT).header("x-ratelimit-remaining", Math.max(0, RATE_LIMIT - w.count)).header("x-ratelimit-reset", reset);
    if (w.count > RATE_LIMIT) {
      reply.header("retry-after", reset);
      return reply.code(429).send({ error: `Too many requests: at most ${RATE_LIMIT} a minute per key. Try again in ${reset} seconds.`, code: "rate_limited" });
    }
    req.apiAuth = auth;
  });

  const allowed = (auth: ApiAuth, op: Operation) => op.scope === null || auth.scopes.has(op.scope);

  /* ---------------- REST ---------------- */
  for (const op of OPERATIONS) {
    app.route({
      method: op.method,
      url: op.path.replace(/\{(\w+)\}/g, ":$1"),
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        const auth = req.apiAuth!;
        if (!allowed(auth, op)) throw new HttpError(403, `This API key does not have the ${op.scope} permission.`, "missing_scope");
        const fromQuery = op.method === "GET" || op.method === "DELETE";
        const raw = { ...((fromQuery ? req.query : req.body) as object | undefined), ...(req.params as object) };
        const result = await op.run(ctx, auth, op.input.parse(raw));
        if (op.created) reply.code(201);
        return result;
      },
    });
  }

  app.get("/api/v1/openapi.json", async (req) => openApiDocument(`${req.protocol}://${req.host}`));

  /* ---------------- MCP (Streamable HTTP, JSON responses, no sessions) ---------------- */
  app.post("/mcp", async (req, reply) => {
    // Browsers on other sites must not reach this, even with a key (DNS rebinding).
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
      try {
        if (new URL(origin).host !== req.host) return reply.code(403).send({ error: "Requests from other web pages are not allowed.", code: "origin" });
      } catch {
        return reply.code(403).send({ error: "Bad Origin header.", code: "origin" });
      }
    }
    const body = req.body;
    const messages = Array.isArray(body) ? body : [body];
    const answers = [];
    for (const m of messages) {
      const answer = await handleMcp(ctx, req.apiAuth!, m);
      if (answer) answers.push(answer);
    }
    if (!answers.length) return reply.code(202).send();
    return Array.isArray(body) ? answers : answers[0];
  });
  const noStream = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header("allow", "POST").send({ error: "This MCP server answers POST requests only; it does not keep streams or sessions.", code: "method" });
  app.get("/mcp", noStream);
  app.delete("/mcp", noStream);
}

/* ------------------------------------------------------------------ */
/* MCP                                                                  */
/* ------------------------------------------------------------------ */

export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function mcpTools(scopes: ReadonlySet<ApiScope>) {
  return OPERATIONS.filter((op) => !op.restOnly && (op.scope === null || scopes.has(op.scope))).map((op) => ({
    name: op.name,
    title: op.title,
    description: op.description + (op.readOnly ? "" : " This changes data in OpenTipsoi: confirm with the person first."),
    inputSchema: jsonSchema(op.input),
    annotations: {
      title: op.title,
      readOnlyHint: op.readOnly,
      destructiveHint: op.readOnly ? false : !!op.destructive,
      idempotentHint: op.readOnly || !!op.idempotent,
      openWorldHint: false,
    },
  }));
}

async function instructions(ctx: AppContext) {
  const [c] = await ctx.db.select().from(companySettings).limit(1);
  return [
    `OpenTipsoi is the attendance, leave and payroll system of ${c?.name ?? "this company"}, fed by Tipsoi biometric devices (face, fingerprint, card).`,
    `Dates are the company's local dates in ${c?.timeZone ?? "Asia/Dhaka"}; times are ISO 8601. Today's date is in get_api_info.`,
    "Employees have an id (OpenTipsoi's) and a code (the company's employee number). Find people with list_employees and its search field before using an id.",
    "For questions about today, start with get_today_overview. For a period, use get_daily_attendance or get_monthly_attendance.",
    "Tools that change data (adding people, asking for or deciding leave, adding a missed punch) are recorded in the activity log under this API key's name. Confirm with the person before using them.",
    "Some names are in Bangla; answer in the language the person uses.",
  ].join("\n");
}

function rpcError(id: RpcMessage["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function errorText(err: unknown) {
  if (err instanceof z.ZodError) return err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join(" ");
  if (err instanceof HttpError) return err.message;
  const pg = (err as { cause?: { code?: string } }).cause ?? (err as { code?: string });
  if (pg?.code === "23505") return "That already exists (for example the employee number or device ID is taken).";
  if (pg?.code === "23503") return "That refers to something that does not exist.";
  return null;
}

export async function handleMcp(ctx: AppContext, auth: ApiAuth, m: unknown): Promise<object | null> {
  if (!m || typeof m !== "object") return rpcError(null, -32700, "Expected a JSON-RPC message.");
  const msg = m as RpcMessage;
  const isNotification = msg.id === undefined;
  if (typeof msg.method !== "string") return isNotification ? null : rpcError(msg.id, -32600, "Invalid request.");
  if (isNotification) return null;
  const ok = (result: object) => ({ jsonrpc: "2.0", id: msg.id, result });
  const params = msg.params ?? {};

  switch (msg.method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return ok({
        protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "opentipsoi", title: "OpenTipsoi", version: APP_VERSION },
        instructions: await instructions(ctx),
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: mcpTools(auth.scopes) });
    case "tools/call": {
      const name = String(params.name ?? "");
      const op = OPERATIONS.find((o) => o.name === name && !o.restOnly);
      if (!op) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      if (op.scope && !auth.scopes.has(op.scope)) {
        return ok({ content: [{ type: "text", text: `This API key does not have the ${op.scope} permission needed for ${name}.` }], isError: true });
      }
      try {
        const result = await op.run(ctx, auth, op.input.parse(params.arguments ?? {}));
        const structured = result && typeof result === "object" && !Array.isArray(result) ? (result as object) : { data: result };
        return ok({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: structured });
      } catch (err) {
        const text = errorText(err);
        if (text === null) {
          ctx.logger.error({ err, tool: name }, "MCP tool failed");
          return ok({ content: [{ type: "text", text: "Something went wrong on the server." }], isError: true });
        }
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/* ------------------------------------------------------------------ */
/* OpenAPI                                                              */
/* ------------------------------------------------------------------ */

export function openApiDocument(serverUrl?: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  const errors = (codes: number[]) =>
    Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));
  for (const op of OPERATIONS) {
    const schema = jsonSchema(op.input) as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
    const props = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const inPath = new Set(op.pathParams ?? []);
    const fromQuery = op.method === "GET" || op.method === "DELETE";
    const parameters = Object.entries(props)
      .filter(([k]) => inPath.has(k) || fromQuery)
      .map(([k, s]) => ({
        name: k,
        in: inPath.has(k) ? "path" : "query",
        required: inPath.has(k) || required.has(k),
        description: s.description,
        schema: { ...s, description: undefined },
      }));
    const bodyProps = Object.fromEntries(Object.entries(props).filter(([k]) => !inPath.has(k)));
    const bodyRequired = [...required].filter((k) => !inPath.has(k));
    paths[op.path] ??= {};
    paths[op.path]![op.method.toLowerCase()] = {
      operationId: op.name,
      summary: op.title,
      description: op.description + (op.scope ? `\n\nNeeds the \`${op.scope}\` permission.` : ""),
      tags: [op.tag],
      "x-required-scope": op.scope,
      parameters,
      ...(!fromQuery
        ? {
            requestBody: {
              required: bodyRequired.length > 0,
              content: { "application/json": { schema: { type: "object", properties: bodyProps, required: bodyRequired.length ? bodyRequired : undefined, additionalProperties: false } } },
            },
          }
        : {}),
      responses: {
        [op.created ? "201" : "200"]: { description: "Done.", content: { "application/json": { schema: { type: "object" } } } },
        ...errors([400, 401, 403, ...(op.pathParams ? [404] : []), 429]),
      },
    };
  }

  const eventEnvelope = (type: string) => ({
    type: "object",
    required: ["id", "type", "timestamp", "data"],
    properties: {
      id: { type: "string", description: "Same as the webhook-id header. Use it to ignore repeats.", example: "evt_1042" },
      type: { type: "string", const: type },
      timestamp: { type: "string", format: "date-time" },
      data: { type: "object" },
    },
  });

  return {
    openapi: "3.1.0",
    info: {
      title: "OpenTipsoi API",
      version: APP_VERSION,
      description:
        "Connect ERP, CRM, accounting and AI tools to OpenTipsoi. Send an API key from Settings → Integrations as `Authorization: Bearer otk_…`. " +
        "Lists are paged: pass `next_cursor` back as `cursor`. Errors look like `{ \"error\": \"…\", \"code\": \"…\" }`. " +
        `At most ${RATE_LIMIT} requests a minute per key. AI agents can use the same tools over MCP at /mcp.`,
      license: { name: "AGPL-3.0-or-later", url: "https://www.gnu.org/licenses/agpl-3.0.html" },
    },
    servers: serverUrl ? [{ url: serverUrl }] : undefined,
    security: [{ apiKey: [] }],
    tags: [...new Set(OPERATIONS.map((o) => o.tag))].map((name) => ({ name })),
    paths,
    webhooks: Object.fromEntries(
      EVENT_TYPES.map((t) => [
        t,
        {
          post: {
            summary: t,
            description:
              `${EVENT_CATALOG[t].description} Needs \`${EVENT_CATALOG[t].scope}\` to read from /api/v1/events. ` +
              "Signed with Standard Webhooks headers: webhook-id, webhook-timestamp, webhook-signature.",
            requestBody: { content: { "application/json": { schema: eventEnvelope(t) } } },
            responses: { "200": { description: "Any 2xx answer means received. Anything else is tried again later." } },
          },
        },
      ]),
    ),
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: `API key from Settings → Integrations. Permissions: ${API_SCOPES.map((s) => `${s} (${SCOPE_INFO[s]})`).join("; ")}` },
      },
      schemas: {
        Error: { type: "object", required: ["error"], properties: { error: { type: "string" }, code: { type: "string" } } },
      },
      responses: Object.fromEntries(
        [
          [400, "The input is not valid; the message says why."],
          [401, "No API key, or it is not valid."],
          [403, "The key does not have the permission this needs."],
          [404, "Not found."],
          [429, "Too many requests. Wait for Retry-After seconds."],
        ].map(([c, d]) => [`E${c}`, { description: d, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } }]),
      ),
    },
  };
}
