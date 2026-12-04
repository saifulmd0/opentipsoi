import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/common";
import { formatDate, formatTime, timeAgo } from "../format";
import { useT } from "../i18n";

interface Meta {
  scopes: { id: string; description: string }[];
  events: { id: string; scope: string; description: string }[];
  tools: { name: string; title: string; readOnly: boolean }[];
  rateLimit: number;
}

interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  createdByName: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  revokedAt: string | null;
}

interface Webhook {
  id: number;
  name: string;
  url: string;
  events: string[];
  active: boolean;
  disabledReason: string | null;
  apiKeyId: number | null;
  createdByName: string;
  createdAt: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  pending: number;
  failedThisWeek: number;
}

interface Delivery {
  id: number;
  type: string | null;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  eventId?: string;
  data?: unknown;
}

const READ_SCOPES = ["employees:read", "attendance:read", "leave:read", "devices:read"];
const SCOPE_GROUPS: { title: string; scopes: string[] }[] = [
  { title: "Employees", scopes: ["employees:read", "employees:write"] },
  { title: "Attendance", scopes: ["attendance:read", "attendance:write"] },
  { title: "Leave", scopes: ["leave:read", "leave:write"] },
  { title: "Pay and devices", scopes: ["payroll:read", "devices:read"] },
  { title: "Automation tools", scopes: ["webhooks:manage"] },
];
const SCOPE_LABEL: Record<string, string> = {
  "employees:read": "See employees",
  "employees:write": "Add and change employees",
  "attendance:read": "See punches and attendance",
  "attendance:write": "Add missed punches",
  "leave:read": "See leave",
  "leave:write": "Ask for and decide leave",
  "payroll:read": "See payroll, payslips and bank details",
  "devices:read": "See devices",
  "webhooks:manage": "Add its own webhooks",
};

/** Permissions whose short label needs the longer description next to it. */
const EXPLAIN = new Set(["payroll:read", "attendance:write", "webhooks:manage"]);

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1800);
    });
  };
  return { copied, copy };
}

/** A block of text to copy, such as a command or a key. */
function Snippet({ id, label, text, children }: { id: string; label: string; text: string; children?: ReactNode }) {
  const t = useT();
  const { copied, copy } = useCopy();
  return (
    <div className="snippet">
      <div className="snippet-head">
        <span>{label}</span>
        <button type="button" className="small-button" onClick={() => copy(id, text)}>
          {copied === id ? t("Copied") : t("Copy")}
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
      {children}
    </div>
  );
}

export function IntegrationsPage() {
  const t = useT();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Meta>("/api/integrations/meta")
      .then(setMeta)
      .catch((e: Error) => setError(e.message));
  }, []);
  const origin = window.location.origin;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Integrations")}</h1>
          <p>{t("Connect your ERP, accounting software, CRM or an AI assistant to OpenTipsoi.")}</p>
        </div>
        <a className="button" href="https://github.com/saifulmd0/opentipsoi/blob/main/docs/API.md" target="_blank" rel="noreferrer">
          {t("API guide")}
        </a>
      </div>
      <ErrorNotice message={error} />

      <section className="section">
        <h2>{t("How other software connects")}</h2>
        <div className="connect-grid">
          <div className="surface">
            <h3>{t("REST API")}</h3>
            <p className="muted small">{t("For ERPs, accounting and CRMs: read employees, punches, attendance, leave and payroll, and add or change records.")}</p>
            <code className="endpoint">{origin}/api/v1</code>
            <p className="small">
              <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
                {t("OpenAPI description")}
              </a>
              {meta && <span className="muted"> · {t("Up to {n} requests a minute per key", { n: meta.rateLimit })}</span>}
            </p>
          </div>
          <div className="surface">
            <h3>{t("Webhooks")}</h3>
            <p className="muted small">{t("OpenTipsoi tells another program the moment something happens: a punch, new leave, a final payroll month.")}</p>
            <p className="small">{t("Each message is signed, so the receiver can check it came from here.")}</p>
          </div>
          <div className="surface">
            <h3>{t("AI assistants (MCP)")}</h3>
            <p className="muted small">{t("Claude, Cursor and other assistants that support MCP can answer questions like “who is late today?” and help with leave, using the permissions of their key.")}</p>
            <code className="endpoint">{origin}/mcp</code>
          </div>
        </div>
        {origin.startsWith("http://") && !/^http:\/\/(localhost|127\.|192\.168\.|10\.)/.test(origin) && (
          <div className="notice waiting small" style={{ marginTop: "0.75rem" }}>
            {t("This address is not HTTPS. Keys sent over plain HTTP can be read on the way. Set up HTTPS before connecting software from outside the office.")}
          </div>
        )}
      </section>

      {meta && <KeysSection meta={meta} origin={origin} />}
      {meta && <WebhooksSection meta={meta} />}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* API keys                                                             */
/* ------------------------------------------------------------------ */

function KeysSection({ meta, origin }: { meta: Meta; origin: string }) {
  const t = useT();
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(READ_SCOPES);
  const [made, setMade] = useState<{ name: string; key: string; scopes: string[] } | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<number | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  const load = useCallback(() => {
    api<ApiKey[]>("/api/integrations/keys")
      .then(setKeys)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<ApiKey & { key: string }>("/api/integrations/keys", { method: "POST", body: { name, scopes } });
      setMade({ name: res.name, key: res.key, scopes: res.scopes });
      setAdding(false);
      setName("");
      setScopes(READ_SCOPES);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function revoke(id: number) {
    setError(null);
    try {
      await api(`/api/integrations/keys/${id}`, { method: "DELETE" });
      setConfirmRevoke(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const toggle = (s: string) => setScopes((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]));
  const visible = keys?.filter((k) => showRevoked || !k.revokedAt) ?? [];
  const revokedCount = keys?.filter((k) => k.revokedAt).length ?? 0;
  const describe = (s: string) => meta.scopes.find((x) => x.id === s)?.description ?? "";

  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{t("API keys")}</h2>
          <p className="muted small section-hint">{t("Give each program its own key with only the permissions it needs. A key works for the REST API and for AI assistants.")}</p>
        </div>
        {!adding && (
          <button className="primary" onClick={() => setAdding(true)}>
            {t("New key")}
          </button>
        )}
      </div>

      {made && (
        <div className="notice good key-made" role="status">
          <p>
            <strong>{t("Key for {name} is ready.", { name: made.name })}</strong> {t("Copy it now: it is shown only this once. If it is lost, revoke it and make a new one.")}
          </p>
          <Snippet id="key" label={t("API key")} text={made.key} />
          <details>
            <summary>{t("How to use it")}</summary>
            <Snippet id="curl" label={t("Try it from a terminal")} text={`curl -H "Authorization: Bearer ${made.key}" ${origin}/api/v1`} />
            <Snippet id="claude" label={t("Add to Claude Code")} text={`claude mcp add --transport http opentipsoi ${origin}/mcp --header "Authorization: Bearer ${made.key}"`} />
            <Snippet
              id="mcp-json"
              label={t("Other AI apps (MCP settings file)")}
              text={JSON.stringify({ mcpServers: { opentipsoi: { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${made.key}` } } } }, null, 2)}
            />
          </details>
          <button className="quiet" onClick={() => setMade(null)}>
            {t("I have saved it")}
          </button>
        </div>
      )}

      {adding && (
        <form className="surface" onSubmit={create}>
          <div className="field">
            <label htmlFor="key-name">{t("Name")}</label>
            <input id="key-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. ERPNext, Tally sync, Claude")} autoFocus />
            <span className="hint">{t("The program that will use it. Changes it makes show under this name in the activity log.")}</span>
          </div>
          <fieldset className="scope-picker">
            <legend className="legend">{t("Permissions")}</legend>
            <p className="small presets">
              <button type="button" className="link-button" onClick={() => setScopes(READ_SCOPES)}>
                {t("Read only, without pay")}
              </button>{" "}
              ·{" "}
              <button type="button" className="link-button" onClick={() => setScopes(meta.scopes.map((s) => s.id))}>
                {t("Everything")}
              </button>
            </p>
            <div className="scope-groups">
              {SCOPE_GROUPS.map((g) => (
                <div key={g.title}>
                  <h4>{t(g.title)}</h4>
                  {g.scopes.map((s) => (
                    <label className="check" key={s} title={describe(s)}>
                      <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggle(s)} />
                      <span>
                        {t(SCOPE_LABEL[s] ?? s)}
                        {EXPLAIN.has(s) && <span className="muted small"> · {t(describe(s))}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={!scopes.length}>
              {t("Make key")}
            </button>
            <button type="button" className="quiet" onClick={() => setAdding(false)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
      <ErrorNotice message={error} />

      {keys && keys.length === 0 && !adding && <p className="empty">{t("No keys yet. Make one for each program you want to connect.")}</p>}
      {visible.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Name")}</th>
                <th>{t("Permissions")}</th>
                <th>{t("Last used")}</th>
                <th className="num">
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((k) => (
                <tr key={k.id}>
                  <td>
                    {k.name}
                    <div className="muted small">
                      <code>{k.prefix}…</code> · {t("made by {name}, {date}", { name: k.createdByName, date: formatDate(k.createdAt) })}
                    </div>
                    {k.revokedAt && <div className="status blocked small">{t("Revoked {date}", { date: formatDate(k.revokedAt) })}</div>}
                  </td>
                  <td className="small">{k.scopes.map((s) => t(SCOPE_LABEL[s] ?? s)).join(", ")}</td>
                  <td className="small">
                    {timeAgo(k.lastUsedAt)}
                    {k.lastUsedIp && <div className="muted">{k.lastUsedIp}</div>}
                  </td>
                  <td className="num">
                    {!k.revokedAt &&
                      (confirmRevoke === k.id ? (
                        <span className="inline-row">
                          <button className="danger" onClick={() => void revoke(k.id)}>
                            {t("Revoke")}
                          </button>
                          <button className="quiet" onClick={() => setConfirmRevoke(null)}>
                            {t("Cancel")}
                          </button>
                        </span>
                      ) : (
                        <button className="quiet danger" onClick={() => setConfirmRevoke(k.id)}>
                          {t("Revoke")}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {revokedCount > 0 && (
        <button className="link-button small" onClick={() => setShowRevoked((v) => !v)}>
          {showRevoked ? t("Hide revoked keys") : t("Show revoked keys ({n})", { n: revokedCount })}
        </button>
      )}
      <details className="small tool-list">
        <summary>{t("What an AI assistant can do with a key that has every permission")}</summary>
        <ul>
          {meta.tools.map((tool) => (
            <li key={tool.name}>
              {t(tool.title)} {!tool.readOnly && <span className="muted">· {t("changes data, asks first")}</span>}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Webhooks                                                             */
/* ------------------------------------------------------------------ */

interface HookForm {
  id: number | null;
  name: string;
  url: string;
  events: string[];
}

function WebhooksSection({ meta }: { meta: Meta }) {
  const t = useT();
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<HookForm | null>(null);
  const [secret, setSecret] = useState<{ id: number; value: string; isNew: boolean } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [result, setResult] = useState<{ id: number; text: string; ok: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ id: number; what: "delete" | "rotate" } | null>(null);

  const load = useCallback(() => {
    api<Webhook[]>("/api/integrations/webhooks")
      .then(setHooks)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const run = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    await run(async () => {
      const body = { name: form.name, url: form.url, events: form.events };
      if (form.id) {
        await api(`/api/integrations/webhooks/${form.id}`, { method: "PATCH", body });
      } else {
        const res = await api<Webhook & { secret: string }>("/api/integrations/webhooks", { method: "POST", body });
        setSecret({ id: res.id, value: res.secret, isNew: true });
      }
      setForm(null);
    });
  }

  async function test(id: number) {
    setResult(null);
    await run(async () => {
      const d = await api<Delivery>(`/api/integrations/webhooks/${id}/test`, { method: "POST" });
      setResult({
        id,
        ok: d.status === "delivered",
        text: d.status === "delivered" ? t("Delivered: the receiver answered {code} in {ms} ms.", { code: String(d.responseStatus), ms: String(d.durationMs) }) : d.error ?? t("It did not arrive."),
      });
    });
  }

  const allEvents = form?.events.includes("*");
  const toggleEvent = (id: string) =>
    setForm((f) => (f ? { ...f, events: f.events.includes(id) ? f.events.filter((x) => x !== id) : [...f.events.filter((x) => x !== "*"), id] } : f));
  const eventGroups = [...new Set(meta.events.map((e) => e.id.split(".")[0]!))];
  const insecure = form && /^http:\/\//.test(form.url) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[^/]*\.local\b)/.test(form.url);

  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{t("Webhooks")}</h2>
          <p className="muted small section-hint">{t("Addresses OpenTipsoi calls when something happens. If the receiver is down, it tries again for about three days.")}</p>
        </div>
        {!form && (
          <button className="primary" onClick={() => setForm({ id: null, name: "", url: "", events: ["punch.created"] })}>
            {t("New webhook")}
          </button>
        )}
      </div>

      {secret && (
        <div className="notice good" role="status">
          <p>{secret.isNew ? t("Webhook added. Give this signing secret to the receiving program so it can check each message.") : t("Signing secret:")}</p>
          <Snippet id="secret" label={t("Signing secret")} text={secret.value} />
          <button className="quiet" onClick={() => setSecret(null)}>
            {t("Hide")}
          </button>
        </div>
      )}

      {form && (
        <form className="surface" onSubmit={save}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="hook-name">{t("Name")}</label>
              <input id="hook-name" required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t("e.g. ERPNext check-ins")} />
            </div>
            <div className="field wide">
              <label htmlFor="hook-url">{t("Address (URL)")}</label>
              <input id="hook-url" type="url" required maxLength={2000} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://erp.example.com/hooks/opentipsoi" />
              {insecure && <span className="hint warn-text">{t("Use https:// for anything outside your office network.")}</span>}
            </div>
          </div>
          <fieldset className="scope-picker">
            <legend className="legend">{t("Send these events")}</legend>
            <label className="check">
              <input type="checkbox" checked={!!allEvents} onChange={(e) => setForm({ ...form, events: e.target.checked ? ["*"] : [] })} />
              <span>{t("Everything, including events added in later versions")}</span>
            </label>
            {!allEvents && (
              <div className="scope-groups">
                {eventGroups.map((g) => (
                  <div key={g}>
                    {meta.events
                      .filter((e) => e.id.startsWith(g + "."))
                      .map((e) => (
                        <label className="check" key={e.id}>
                          <input type="checkbox" checked={form.events.includes(e.id)} onChange={() => toggleEvent(e.id)} />
                          <span>
                            <code>{e.id}</code>
                            <span className="muted small"> {t(e.description)}</span>
                          </span>
                        </label>
                      ))}
                  </div>
                ))}
              </div>
            )}
          </fieldset>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={!form.events.length}>
              {form.id ? t("Save") : t("Add webhook")}
            </button>
            <button type="button" className="quiet" onClick={() => setForm(null)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
      <ErrorNotice message={error} />

      {hooks && hooks.length === 0 && !form && <p className="empty">{t("No webhooks yet.")}</p>}
      {hooks?.map((h) => (
        <div className="surface hook" key={h.id}>
          <div className="hook-head">
            <div>
              <strong>{h.name}</strong> {h.apiKeyId && <span className="muted small">{t("added by a program")}</span>}
              <div className="small hook-url">{h.url}</div>
              <div className="muted small">{h.events.includes("*") ? t("All events") : h.events.join(", ")}</div>
            </div>
            <div className="hook-state small">
              {h.active ? <span className="status online">{t("On")}</span> : <span className="status blocked">{t("Off")}</span>}
              <div className="muted">
                {h.lastSuccessAt ? t("Last delivered {when}", { when: timeAgo(h.lastSuccessAt) }) : t("Nothing delivered yet")}
              </div>
              {h.pending > 0 && <div className="warn-text">{t("{n} waiting to be sent", { n: h.pending })}</div>}
              {h.failedThisWeek > 0 && <div className="bad-text">{t("{n} failed this week", { n: h.failedThisWeek })}</div>}
            </div>
          </div>
          {h.disabledReason && <p className="small bad-text">{t(h.disabledReason)}</p>}
          {result?.id === h.id && <p className={`small ${result.ok ? "ok-text" : "bad-text"}`}>{result.text}</p>}
          <div className="inline-row hook-actions">
            <button className="small-button" onClick={() => void test(h.id)}>
              {t("Send test")}
            </button>
            <button className="small-button" onClick={() => setOpen(open === h.id ? null : h.id)} aria-expanded={open === h.id}>
              {t("Deliveries")}
            </button>
            <button className="small-button" onClick={() => setForm({ id: h.id, name: h.name, url: h.url, events: h.events })}>
              {t("Edit")}
            </button>
            <button className="small-button" onClick={() => void run(() => api(`/api/integrations/webhooks/${h.id}`, { method: "PATCH", body: { active: !h.active } }))}>
              {h.active ? t("Turn off") : t("Turn on")}
            </button>
            <button className="small-button" onClick={() => void run(async () => setSecret({ id: h.id, value: (await api<{ secret: string }>(`/api/integrations/webhooks/${h.id}/secret`)).secret, isNew: false }))}>
              {t("Show secret")}
            </button>
            {confirm?.id === h.id ? (
              <>
                <button
                  className="danger"
                  onClick={() =>
                    void run(async () => {
                      if (confirm.what === "delete") await api(`/api/integrations/webhooks/${h.id}`, { method: "DELETE" });
                      else setSecret({ id: h.id, value: (await api<{ secret: string }>(`/api/integrations/webhooks/${h.id}/secret`, { method: "POST" })).secret, isNew: false });
                      setConfirm(null);
                    })
                  }
                >
                  {confirm.what === "delete" ? t("Delete webhook") : t("Make new secret (the old one stops working)")}
                </button>
                <button className="quiet" onClick={() => setConfirm(null)}>
                  {t("Cancel")}
                </button>
              </>
            ) : (
              <>
                <button className="quiet" onClick={() => setConfirm({ id: h.id, what: "rotate" })}>
                  {t("New secret")}
                </button>
                <button className="quiet danger" onClick={() => setConfirm({ id: h.id, what: "delete" })}>
                  {t("Delete")}
                </button>
              </>
            )}
          </div>
          {open === h.id && <Deliveries webhookId={h.id} onChanged={load} />}
        </div>
      ))}
    </section>
  );
}

function Deliveries({ webhookId, onChanged }: { webhookId: number; onChanged: () => void }) {
  const t = useT();
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<number | null>(null);
  const load = useCallback(() => {
    api<Delivery[]>(`/api/integrations/webhooks/${webhookId}/deliveries`)
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, [webhookId]);
  useEffect(load, [load]);

  if (!rows) return <ErrorNotice message={error} />;
  if (!rows.length) return <p className="muted small">{t("Nothing sent yet.")}</p>;
  const label = { delivered: t("Delivered"), pending: t("Waiting"), failed: t("Failed") };
  const cls = { delivered: "status online", pending: "status pending", failed: "status blocked" };
  return (
    <div className="table-wrap deliveries">
      <table>
        <thead>
          <tr>
            <th>{t("When")}</th>
            <th>{t("Event")}</th>
            <th>{t("Result")}</th>
            <th className="num">
              <span className="visually-hidden">{t("Actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id}>
              <td className="small nowrap">
                {formatDate(d.createdAt)} {formatTime(d.createdAt)}
              </td>
              <td className="small">
                <code>{d.type}</code>
                <div>
                  <button className="link-button small" onClick={() => setShow(show === d.id ? null : d.id)}>
                    {show === d.id ? t("Hide data") : t("Show data")}
                  </button>
                </div>
                {show === d.id && <pre className="payload">{JSON.stringify(d.data, null, 2)}</pre>}
              </td>
              <td className="small">
                <span className={cls[d.status]}>{label[d.status]}</span>
                {d.attempts > 1 && <span className="muted"> · {t("{n} tries", { n: d.attempts })}</span>}
                {d.responseStatus !== null && <span className="muted"> · HTTP {d.responseStatus}</span>}
                {d.error && <div className="bad-text">{d.error}</div>}
                {d.status === "pending" && d.nextAttemptAt && <div className="muted">{t("Next try {when}", { when: `${formatDate(d.nextAttemptAt)} ${formatTime(d.nextAttemptAt)}` })}</div>}
              </td>
              <td className="num">
                {d.status !== "delivered" && (
                  <button
                    className="small-button"
                    onClick={() =>
                      void api(`/api/integrations/deliveries/${d.id}/resend`, { method: "POST" })
                        .then(() => setTimeout(() => (load(), onChanged()), 1500))
                        .catch((e: Error) => setError(e.message))
                    }
                  >
                    {t("Send again")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorNotice message={error} />
    </div>
  );
}
