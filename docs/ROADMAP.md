# Roadmap

Target for v1: a self-hosted **full HR suite** (attendance, leave, payroll and employee
self-service) for Tipsoi Prompt devices. Built in phases so each one is usable on its own.

Stack: TypeScript end to end. Node (Fastify) + PostgreSQL (Drizzle) + React (Vite),
shipped as one `docker compose up`.

## Phase 0: Device gateway ✅ (simulator) · ⏳ (real P205)

- [x] XML protocol codec: UTF-16 base64 names (Bangla works), base64 card numbers, device timestamps
- [x] Register/Login, including the P205 quirks (serial sent as CloudId; comm password or serial sent as token)
- [x] Device approval, IP allowlist, secret path
- [x] TimeLog/AdminLog stored before ack, duplicate-proof, photos kept separately
- [x] One-at-a-time command queue with timeouts and reply matching
- [x] User list/get/set/delete, device status/info, remote enroll
- [x] Postgres schema + migrations, temporary admin API, P205 simulator
- [x] Live session with the real P205 ([LIVE-DEVICE-TEST.md](LIVE-DEVICE-TEST.md))
- [x] Pull historical logs: `GetFirstGlog`/`GetNextGlog` with `BeginLogPos`, worked out from the
      related M50/AMT protocol and confirmed on a P205 (December 2026). Device page → "Punches
      stored on the device": reads all, or from a date; resumable; duplicates skipped.
- [x] Fingerprint and face template copy between devices (`GetFingerData`/`GetFaceData` → `SetFingerData`/`SetFaceData`).
      Reading confirmed on a P205; writing is tested on the simulator and needs a second real device to confirm.

## Phase 0.5: First admin interface ✅

- [x] Live punch screen, who's in now, devices with approve/block and settings
- [x] People on each device: add, enroll (finger/face/card), remove; saved copy works offline
- [x] Punch history by day/device/person with CSV export (Excel-safe Bangla)

## Phase 1: Foundations ✅ (December 2026)

Done: accounts and roles (owner/admin/HR/employee) with first-run setup, two-step sign-in
(authenticator apps), branches/departments/designations, employees (English + Bangla names,
one device ID across devices, personal details, emergency contact, line manager, bank and
mobile-wallet details, photo, documents), bulk import from Excel, import from a device,
missing/left-but-enrolled checks, push to the branch's devices, activity log.
Bangla: the employee portal, sign-in and payslips. Still to do: Bangla for the staff screens.


- Accounts and roles: owner, HR admin, manager (own team), employee; sessions, password reset, 2FA for admins
- Organization: company settings, branches, departments, designations, grades
- Employees: profile, joining and confirmation dates, documents, emergency contacts, photo
- Device mapping: one employee to one device user ID; push a person to every device in their branch; detect people enrolled at the terminal but unknown to HR
- Audit trail for every change
- Web app shell, Bangla + English throughout, mobile-friendly
- Live dashboard: who is in, who is late, which devices are offline

## Phase 2: Attendance ✅ (December 2026)

Done: shifts (night shifts across midnight, weekly offs, grace, early leave, half day,
overtime minimum and rounding), shift changes from a date on, a day-by-day roster,
holidays per branch with Bangladesh's fixed-date public holidays, hand-added punches
with owner/admin approval, daily report, monthly summary, printable job card, CSV export.
Attendance is computed from raw punches whenever it is viewed. Changing a shift's rules
takes effect from a chosen date; earlier days keep the rules they had (kept in
shift_rule_history), unless the change is marked as fixing a mistake on every day.
Also done: rotating rosters (a repeating pattern filled over a date range, optionally staggered),
Excel (.xlsx) export of every report, late/absent alerts (Phase 5).

- Shifts (fixed, flexible, night shifts that cross midnight), rosters, weekly offs
- Rules: grace time, late, early leave, half day, absent, overtime thresholds
- Holiday calendar (Bangladesh government holidays, which follow the lunar calendar, plus company holidays)
- Daily attendance computed from raw punches; recompute when rules change
- Manual corrections and missed-punch requests with approval
- Reports: daily, monthly summary, individual job card, late/absent lists; Excel and PDF export

## Phase 3: Leave ✅ (December 2026)

Done: leave types seeded from the Labour Act (casual 10, sick 14, earned 1 per 18 days worked
after a year up to 40, maternity 112 days for women after 6 months, leave without pay), all
editable; allowances given yearly (pro-rated for joiners), monthly, or per days worked; service
requirement, carry-over and maximum balance; half days; opening balances and corrections;
requests checked for balance, overlap and eligibility; line manager then HR approval; approved
leave shows on attendance and is paid or deducted by payroll; unused leave of types marked
"paid out" is paid in the month someone leaves (gross ÷ 30 a day). Leave is counted in the
year it starts.

- Leave types, yearly quotas, accrual, carry-forward, encashment
- Apply, approve and cancel flow, with manager → HR chains
- Attendance integration: approved leave is not counted as absent
- Defaults from the Bangladesh Labour Act. These must be checked with an HR/legal
  professional before shipping: casual, sick, earned (annual), maternity and festival leave

## Phase 4: Payroll ✅ (December 2026)

Done: salary parts (basic, house rent as % of basic, medical, conveyance, food, tax) with a
"split a gross amount" helper; salaries effective from a date (part months and mid-month raises
pro-rated by days); deductions for absence and unpaid leave (basic or gross, ÷ 30, days in month
or working days), every N late days as a day; overtime at basic ÷ 208 × 2 (all settings);
provident fund; advances and loans with instalments; bonuses as % of basic or fixed; hold
someone's pay; draft → final (locked; owner can reopen the latest); payslips to print or save
as PDF; salary sheet (Excel), bank transfer and mobile-wallet lists (CSV). Income tax is a monthly
amount per person (no slab calculation), on purpose: have an accountant set it.

- Salary structures (basic, house rent, medical, conveyance; configurable per grade)
- Attendance-driven deductions, overtime pay, festival bonuses, arrears
- Advances and loans with instalments
- Tax deduction at source, provident fund
- Payslips (PDF); bank and mobile-wallet disbursement sheets
- All statutory formulas configurable and reviewed by an accountant, not hard-coded

## Parity with Tipsoi's paid plans (from tipsoi.pro, Nov 2026)

Their software costs ৳1,000–2,500 per month, plus add-ons. Features to match, mapped to the phases above:

- Late entry, absent (30 min / 1 h / 2 h after shift start), early exit and **device offline** alerts by email, SMS and app (Phase 2 + 5)
- Leave approval matrix; manual-entry requests (Phase 2–3)
- Overtime management; multiple shifts; rosters with auto rotation; temporary allocation to another site (Phase 2)
- Bulk employee upload; holiday and event calendar; HRIS document storage (Phase 1–2)
- Multiple admin users and an employee self-login (Phase 1 + 5)
- Payroll: payslips, salary sheet, bank/cash payment (Phase 4)
- Mobile punch with geofencing (Phase 5; needs care against spoofing)
- Later, optional: visitor management, accounting exports (Tally, QuickBooks, Odoo)

## Phase 5: Employee self-service ✅ (December 2026)

Done: employee accounts (sign in with email or employee number), installable web app, my
attendance, leave balances and requests, payslips, contact details, password and two-step
sign-in, line managers approve their team's leave and see who is in; Bangla or English.
Alerts by email (SMTP) and SMS (any HTTP gateway): leave asked for / decided, payslips ready,
daily attendance summary to staff, "not in yet" to employees, devices offline.

- Installable web app (PWA): my attendance, apply for leave, payslips, profile updates
- Notifications: email, SMS (local gateways), optional push

## Phase 6: Operations ✅ (December 2026)

Done: nightly backups with 14 days kept and a restore script, upgrade notes, health check,
Excel employee import, going online through a Cloudflare Tunnel with HTTPS
([GOING-ONLINE.md](GOING-ONLINE.md)) and an owner setting that requires two-step sign-in for
every staff account. Moving off Tipsoi's software: employees come in from Excel or straight
from the device, and punch history is read back from the device itself (a P205 keeps up to
150,000 logs). Later, optional: multi-company hosting.

## Interface redesign ✅ (December 2026)

Researched HR, time-tracking and payroll products (Deel, Remote, Deputy, 7shifts, Workable,
Employment Hero, Fresha, QuickBooks) for patterns: a grouped left sidebar, tabbed employee
profiles, status pills, totals as cards, a bottom tab bar for the phone app. The look is built
for this product: Bangladesh flag green as the brand on a cool canvas, red/amber/green kept only
for attendance meaning, a bold green "today" band, and the P205's own blue screen for live punches.
Every staff screen and the employee portal are available in Bangla.

- Put the web interface online (final version, decided December 2026) so staff can use the
  self-service portal from their phones. Until then it is reachable on the office network only;
  the current tunnel carries only the device connection. Needs HTTPS, 2FA for staff and rate limits first.
- TLS guide (Caddy/Traefik) so devices connect over `wss://` if the firmware supports it
- Backups and restore, upgrades, health checks
- Data import from Tipsoi's software or Excel
- Optional later: multi-company hosting

## Decisions

- **License:** AGPL-3.0-or-later.
- **Name:** OpenTipsoi.
- **Tipsoi SDK files:** included in `Resources/`. Tipsoi gives them to device owners for building their own software.
