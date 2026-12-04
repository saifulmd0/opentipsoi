import type { ApiScope } from "../db/schema.js";

/** Every event other software can receive, the scope needed to read it, and what it means. */
export const EVENT_CATALOG = {
  "punch.created": { scope: "attendance:read", description: "Someone punched on a device (face, finger, card or PIN)." },
  "employee.created": { scope: "employees:read", description: "An employee was added." },
  "employee.updated": { scope: "employees:read", description: "An employee's details changed, including when they leave." },
  "leave.requested": { scope: "leave:read", description: "Leave was asked for and waits for a decision." },
  "leave.approved": { scope: "leave:read", description: "Leave was approved (or added already approved)." },
  "leave.rejected": { scope: "leave:read", description: "Leave was rejected by the line manager or HR." },
  "leave.cancelled": { scope: "leave:read", description: "Leave was cancelled or withdrawn." },
  "correction.created": { scope: "attendance:read", description: "A missed punch was added by hand (it may still need approval)." },
  "correction.decided": { scope: "attendance:read", description: "A hand-added punch was approved or rejected." },
  "payroll.finalized": { scope: "payroll:read", description: "A month's payroll was made final; payslips are ready." },
  "payroll.reopened": { scope: "payroll:read", description: "A final month was reopened for changes." },
  "device.online": { scope: "devices:read", description: "A device connected." },
  "device.offline": { scope: "devices:read", description: "A device lost its connection." },
  "device.discovered": { scope: "devices:read", description: "A new device asked to connect and waits for approval." },
} as const satisfies Record<string, { scope: ApiScope; description: string }>;

export type EventType = keyof typeof EVENT_CATALOG;
export const EVENT_TYPES = Object.keys(EVENT_CATALOG) as EventType[];

/** Sent only by the "Send test" button; not something to subscribe to. */
export const TEST_EVENT = "webhook.test";

export const isEventType = (t: string): t is EventType => t in EVENT_CATALOG;

/** Event types a key with these scopes may read. */
export function visibleEventTypes(scopes: ReadonlySet<string>): EventType[] {
  return EVENT_TYPES.filter((t) => scopes.has(EVENT_CATALOG[t].scope));
}

/** What each scope allows, for the settings screen and the API documentation. */
export const SCOPE_INFO: Record<ApiScope, string> = {
  "employees:read": "Read employees, branches, departments and designations.",
  "employees:write": "Add and change employees.",
  "attendance:read": "Read punches, daily attendance and monthly summaries.",
  "attendance:write": "Add missed punches (they wait for approval in OpenTipsoi).",
  "leave:read": "Read leave types, requests and balances.",
  "leave:write": "Ask for leave and approve, reject or cancel it.",
  "payroll:read": "Read payroll months, payslips and employees' bank and wallet details.",
  "devices:read": "Read devices and whether they are online.",
  "webhooks:manage": "Let the program add and remove its own webhooks (used by Zapier, n8n and Make).",
};
