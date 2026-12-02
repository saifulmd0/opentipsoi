// Screenshots of the demo copy in Bangla, for the guide (apps/web/public/guide/*.jpg).
// Run seed-demo.mjs first. See scripts/guide/README.md.
import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const BASE = process.env.GUIDE_BASE ?? "http://localhost:3200";
const OUT = fileURLToPath(new URL("../../apps/web/public/guide", import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
mkdirSync(OUT, { recursive: true });
const ids = JSON.parse(readFileSync(new URL("./.state/ids.json", import.meta.url), "utf8"));
const portal = JSON.parse(readFileSync(new URL("./.state/portal.json", import.meta.url), "utf8"));
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

async function session(viewport, who) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: "bn-BD", timezoneId: "Asia/Dhaka" });
  await ctx.addInitScript(() => localStorage.setItem("ot-lang", "bn"));
  // Pin "now" to 2 December 2026, 6:40 pm, so every picture shows the same day.
  await ctx.addInitScript(() => {
    const fixed = new Date("2026-12-02T18:40:00+06:00").getTime();
    const Real = Date;
    const offset = fixed - Real.now();
    // @ts-ignore
    globalThis.Date = class extends Real {
      constructor(...a) { super(...(a.length ? a : [Real.now() + offset])); }
      static now() { return Real.now() + offset; }
    };
  });
  const page = await ctx.newPage();
  if (who) {
    const res = await page.request.post(`${BASE}/api/auth/login`, { data: who, headers: { "x-opentipsoi": "1" } });
    if (!res.ok()) throw new Error(`login failed ${res.status()}`);
  }
  return { ctx, page };
}

async function shot(page, name, path, opts = {}) {
  if (only.length && !only.includes(name)) return;
  if (path) await page.goto(BASE + path, { waitUntil: "load" });
  await page.waitForTimeout(opts.wait ?? 1500);
  if (opts.before) await opts.before(page);
  await page.waitForTimeout(300);
  const file = `${OUT}/${name}.jpg`;
  if (opts.selector) {
    const el = opts.selector.startsWith("H:")
      ? page.locator("h2, h3").filter({ hasText: opts.selector.slice(2) }).first().locator("xpath=ancestor::*[self::section or contains(@class,'surface')][1]")
      : page.locator(opts.selector).first();
    await el.scrollIntoViewIfNeeded();
    await el.screenshot({ path: file, type: "jpeg", quality: 82 });
  } else {
    await page.screenshot({ path: file, type: "jpeg", quality: 82, fullPage: false });
  }
  console.log("saved", name);
}
const section = (heading) => `H:${heading}`;

// Signed out.
{
  const { ctx, page } = await session({ width: 1280, height: 800 });
  await shot(page, "signin", "/");
  await ctx.close();
}

// Owner on a laptop screen.
{
  const { ctx, page } = await session({ width: 1360, height: 860 }, ids.owner);
  const P = ids.people;
  await shot(page, "today", "/");
  await shot(page, "devices", "/devices");
  await shot(page, "device", "/devices/P20500042");
  await shot(page, "device-history", "/devices/P20500042", { selector: section("ডিভাইসে জমা থাকা পাঞ্চ") });
  await shot(page, "device-people", "/devices/P20500042", { selector: section("এই ডিভাইসে থাকা লোকজন") });
  await shot(page, "employees", "/employees");
  await shot(page, "employee-new", "/employees/new");
  await shot(page, "import", "/employees/import", {
    before: async (p) => {
      await p.fill("#imp-text", "Employee number\tName in English\tName in Bangla\tDevice ID\tDepartment\tJoined on\nEMP-0201\tKarim Sheikh\tকরিম শেখ\t201\tSales\t01/12/2026\nEMP-0202\tLima Begum\tলিমা বেগম\t202\tAccounts\t01/12/2026");
      await p.getByRole("button", { name: "দেখুন" }).click();
      await p.waitForTimeout(800);
    },
  });
  await shot(page, "employee-profile", `/employees/${P["101"]}`);
  await shot(page, "employee-devices", `/employees/${P["101"]}?tab=devices`);
  await shot(page, "employee-shift", `/employees/${P["101"]}?tab=attendance`);
  await shot(page, "employee-portal", `/employees/${P["106"]}?tab=portal`);
  await shot(page, "shifts", "/schedules");
  await shot(page, "shift-new", "/schedules", {
    before: async (p) => {
      await p.getByRole("button", { name: "নতুন শিফট" }).click();
      await p.waitForTimeout(500);
    },
  });
  await shot(page, "roster", "/schedules/roster");
  await shot(page, "holidays", "/schedules/holidays");
  await shot(page, "attendance-daily", "/attendance?date=2026-11-23");
  await shot(page, "attendance-month", "/attendance/month?month=2026-11");
  await shot(page, "jobcard", `/attendance/employees/${P["107"]}?month=2026-11`);
  await shot(page, "corrections", "/attendance/corrections");
  await shot(page, "punches", "/punches");
  await shot(page, "leave", "/leave");
  await shot(page, "leave-balances", "/leave/balances");
  await shot(page, "leave-types", "/leave/types");
  await shot(page, "payroll", "/payroll");
  await shot(page, "payroll-run", `/payroll/runs/${ids.runId}`);
  await shot(page, "salaries", "/payroll/salaries");
  await shot(page, "payroll-settings", "/payroll/settings");
  await shot(page, "loans", "/payroll/loans");
  await shot(page, "settings", "/settings");
  await shot(page, "team", "/settings", { selector: section("টিম") });
  await shot(page, "alerts", "/settings", { selector: section("ইমেইল ও SMS-এ সতর্কবার্তা") });
  await shot(page, "account", "/account");
  await ctx.close();
}

// An employee on a phone.
{
  const { ctx, page } = await session({ width: 390, height: 844 }, { email: portal.login, password: portal.password });
  await shot(page, "portal-home", "/");
  await shot(page, "portal-leave", "/leave");
  await ctx.close();
}

await browser.close();
