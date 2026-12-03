// Fill a demo copy of OpenTipsoi with made-up people and a month of activity, for the guide's
// screenshots. See scripts/guide/README.md. Never point this at real data.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const BASE = process.env.GUIDE_BASE ?? "http://localhost:3200";
const KEY = process.env.GUIDE_SETUP_KEY;
const DB = process.env.GUIDE_DB ?? "opentipsoi_shots";
if (!KEY) throw new Error("Set GUIDE_SETUP_KEY to the demo server's ADMIN_API_TOKEN.");
const STATE = new URL("./.state/", import.meta.url);
mkdirSync(STATE, { recursive: true });
const OWNER = { email: "owner@example.com", password: "demo-owner-password-1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(cookie) {
  return async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { "x-opentipsoi": "1", "content-type": "application/json", ...(cookie ? { cookie: `ot_session=${cookie}` } : { authorization: `Bearer ${KEY}` }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
    return { json: text ? JSON.parse(text) : {}, res };
  };
}
const cookieOf = (res) => /ot_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
const key = client(null);
const api = async (m, p, b) => (await key(m, p, b)).json;

async function login(email, password) {
  const { res } = await client(null)("POST", "/api/auth/login", { email, password }).catch(() => ({ res: null }));
  return res ? cookieOf(res) : null;
}

// Owner account.
const status = await api("GET", "/api/auth/status");
if (status.needsSetup) await api("POST", "/api/auth/setup", { setupKey: KEY, company: process.env.DEMO_COMPANY ?? "NOGOR", name: "Rashed Karim", email: OWNER.email, password: OWNER.password });

// Device: approve, name, branch.
const SERIAL = "P20500042";
let dev;
for (let i = 0; i < 30 && !dev; i++) { dev = (await api("GET", "/api/devices")).find?.((d) => d.serial === SERIAL); if (!dev) await sleep(1000); }
const org0 = await api("GET", "/api/org");
const ensure = async (kind, name) => org0[kind].find((x) => x.name === name) ?? (await api("POST", `/api/org/${kind}`, { name }));
const branch = await ensure("branches", "Head office");
const depts = {}; for (const n of ["Accounts", "Sales", "Operations"]) depts[n] = await ensure("departments", n);
const desig = {}; for (const n of ["Manager", "Accountant", "Sales executive", "Officer"]) desig[n] = await ensure("designations", n);
await api("PATCH", `/api/devices/${SERIAL}`, { status: "approved", name: "Front door P205", branchId: branch.id });

// Wait until the device's people have been read, then make them employees.
for (let i = 0; i < 40; i++) { const u = await api("GET", `/api/devices/${SERIAL}/users`); if ((Array.isArray(u) ? u : u.users ?? []).length > 5) break; await sleep(1000); }
await api("POST", "/api/employees/import", { serial: SERIAL });
let people = await api("GET", "/api/employees?status=all");
people = Array.isArray(people) ? people : people.employees;
const by = (id) => people.find((p) => p.deviceUserId === id);

const DETAILS = {
  "101": { nameEn: "Rahim Uddin", nameBn: "রহিম উদ্দিন", departmentId: depts.Accounts.id, designationId: desig.Accountant.id, gender: "male", phone: "01711000101", basic: 22000 },
  "102": { nameEn: "Nusrat Jahan", nameBn: "নুসরাত জাহান", departmentId: depts.Sales.id, designationId: desig["Sales executive"].id, gender: "female", phone: "01711000102", basic: 18000 },
  "103": { nameEn: "Md Kamrul Hasan", nameBn: "মোঃ কামরুল হাসান", departmentId: depts.Operations.id, designationId: desig.Officer.id, gender: "male", phone: "01711000103", basic: 16000 },
  "104": { nameEn: "Farhana Akter", nameBn: "ফারহানা আক্তার", departmentId: depts.Sales.id, designationId: desig["Sales executive"].id, gender: "female", phone: "01711000104", basic: 18000 },
  "105": { nameEn: "Tanvir Ahmed", nameBn: "তানভীর আহমেদ", departmentId: depts.Operations.id, designationId: desig.Manager.id, gender: "male", phone: "01711000105", basic: 35000 },
  "106": { nameEn: "Sumaiya Islam", nameBn: "সুমাইয়া ইসলাম", departmentId: depts.Accounts.id, designationId: desig.Officer.id, gender: "female", phone: "01711000106", basic: 16000 },
  "107": { nameEn: "Arif Hossain", nameBn: "আরিফ হোসেন", departmentId: depts.Operations.id, designationId: desig.Officer.id, gender: "male", phone: "01711000107", basic: 15000 },
};
const manager = by("105");
for (const [uid, d] of Object.entries(DETAILS)) {
  const p = by(uid); if (!p) continue;
  const { basic: _b, ...fields } = d;
  await api("PATCH", `/api/employees/${p.id}`, { ...fields, branchId: branch.id, joinedOn: "2025-07-01", ...(uid !== "105" ? { managerId: manager.id } : {}) });
}
const admin = by("1"); if (admin) await api("PATCH", `/api/employees/${admin.id}`, { nameEn: "Device admin", status: "left", leftOn: "2025-12-31" });

// Shift and holidays.
const shifts = await api("GET", "/api/shifts");
const def = shifts.find((s) => s.isDefault);
await api("PATCH", `/api/shifts/${def.id}`, { name: "Day", startTime: "10:00", endTime: "19:00", weeklyOffDays: [5], applyFrom: "all" });
await api("POST", "/api/holidays/national", { year: 2026 }).catch(() => undefined);

// A month of punches (1 Nov – 2 Dec 2026, Saturday–Thursday), written straight into the database.
const devId = (await api("GET", "/api/devices")).find((d) => d.serial === SERIAL).id;
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pad = (n) => String(n).padStart(2, "0");
const rows = [];
let logId = 1000;
const absentPlan = { "103": ["2026-11-10", "2026-11-24"], "107": ["2026-11-05", "2026-11-19", "2026-11-26"], "102": ["2026-11-17", "2026-11-18"] };
for (let day = new Date(Date.UTC(2026, 10, 1)); day <= new Date(Date.UTC(2026, 11, 2)); day = new Date(day.getTime() + 86400000)) {
  if (day.getUTCDay() === 5) continue;
  const date = day.toISOString().slice(0, 10);
  for (const uid of Object.keys(DETAILS)) {
    if (absentPlan[uid]?.includes(date)) continue;
    const lateish = uid === "107" || uid === "103" ? 0.45 : 0.12;
    const inMin = 10 * 60 - 12 + Math.floor(rnd() * 30) + (rnd() < lateish ? 20 + Math.floor(rnd() * 35) : 0);
    const outMin = 19 * 60 + Math.floor(rnd() * 75) - (rnd() < 0.05 ? 50 : 0);
    const isToday = date === "2026-12-02";
    for (const [m, st] of [[inMin, "DutyOn"], ...(isToday && uid === "104" ? [] : [[outMin, "DutyOff"]])]) {
      const h = Math.floor(m / 60), mi = m % 60, s = Math.floor(rnd() * 60);
      const local = `${date}T${pad(h)}:${pad(mi)}:${pad(s)}`;
      const utc = new Date(`${local}+06:00`).toISOString();
      const raw = `${date}-T${pad(h)}:${pad(mi)}:${pad(s)}Z`;
      const mode = rnd() < 0.6 ? "FP" : rnd() < 0.5 ? "Face" : "Card";
      rows.push(`(${devId}, ${logId++}, '${uid}', '${utc}', '${raw}', '${mode}', '${st}')`);
    }
  }
}
const sql = `insert into punches (device_id, device_log_id, device_user_id, punched_at, raw_time, verify_mode, attend_status) values\n${rows.join(",\n")}\non conflict do nothing;`;
writeFileSync(new URL("punches.sql", STATE), sql);
execFileSync("sh", ["-c", `docker compose exec -T db psql -q -U opentipsoi -d ${DB} < "${fileURLToPath(new URL("punches.sql", STATE))}"`]);
console.log("punches:", rows.length);

// Leave: one recorded by staff, one asked for in the portal (waits for the manager).
const types = await api("GET", "/api/leave/types");
const CL = types.find((t) => t.code === "CL"), SL = types.find((t) => t.code === "SL");
await api("POST", "/api/leave/requests", { employeeId: by("102").id, leaveTypeId: SL.id, from: "2026-11-17", to: "2026-11-18", reason: "Fever" }).catch((e) => console.log(e.message));
const acct = await api("POST", `/api/employees/${by("104").id}/account`, {});
const temp = acct.temporaryPassword ?? acct.password;
let fc = await login(acct.user?.email ?? acct.email ?? by("104").code, temp) ?? await login(by("104").code, temp);
const farhana = client(fc);
await farhana("POST", "/api/auth/password", { current: temp, next: "farhana-demo-password" });
fc = await login(by("104").code, "farhana-demo-password");
await client(fc)("POST", "/api/me/leave", { leaveTypeId: CL.id, from: "2026-12-10", to: "2026-12-11", reason: "Family wedding" });
writeFileSync(new URL("portal.json", STATE), JSON.stringify({ login: by("104").code, password: "farhana-demo-password" }));

// An HR account that adds a forgotten punch (waits for approval).
const hr = await api("POST", "/api/team", { name: "Sadia HR", email: "hr@example.com", role: "hr" });
let hc = await login("hr@example.com", hr.temporaryPassword);
await client(hc)("POST", "/api/auth/password", { current: hr.temporaryPassword, next: "sadia-demo-password" });
hc = await login("hr@example.com", "sadia-demo-password");
await client(hc)("POST", "/api/corrections", { employeeId: by("107").id, date: "2026-12-01", time: "19:05", reason: "Forgot to punch out, confirmed by manager" });

// Payroll: salaries, an advance, November run made final.
const comps = await api("GET", "/api/payroll/components");
const C = Object.fromEntries(comps.map((c) => [c.code, c]));
for (const [uid, d] of Object.entries(DETAILS)) {
  const lines = [{ componentId: C.BASIC.id, amount: d.basic }, { componentId: C.HRA.id, amount: d.basic / 2 }, { componentId: C.MED.id, amount: 750 }, { componentId: C.CONV.id, amount: 450 }];
  await api("POST", `/api/employees/${by(uid).id}/salary`, { effectiveFrom: "2025-07-01", lines });
}
await api("POST", "/api/payroll/loans", { employeeId: by("107").id, kind: "advance", amount: 6000, instalment: 2000, givenOn: "2026-10-20", startMonth: "2026-11", note: "Medical" }).catch((e) => console.log(e.message));
const run = await api("POST", "/api/payroll/runs", { month: "2026-11" });
const runId = run.id ?? run.run?.id;
await api("POST", `/api/payroll/runs/${runId}/extras`, { employeeIds: [by("105").id], name: "Performance bonus", kind: "earning", amount: 3000 });
await api("POST", `/api/payroll/runs/${runId}/recalculate`, {});
writeFileSync(new URL("ids.json", STATE), JSON.stringify({ runId, people: Object.fromEntries(Object.keys(DETAILS).map((u) => [u, by(u).id])), owner: OWNER }));
console.log("seeded; payroll run", runId);
