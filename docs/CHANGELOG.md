# Changes

## 1.4.0

- **Every punch is kept and shown.** Punches go in and out by turn (10:00 in, 11:00 out, 12:00
  back in, 8:00 PM out). Daily attendance and job cards show each in beside its out, one line per
  stretch, and a new **Away** column with the time out in between. Excel exports add Away (hours)
  and Every punch. Before, a third punch hid the second one from the Out column until the next
  punch, which looked as if it had been deleted.
- **Worked time counts up live.** While someone is in, Worked shows the time so far and keeps
  counting on screen, in daily attendance, the job card and the employee portal ("4h 30m worked so
  far"). It used to stay empty until the out punch.
- **Time away can come off the hours worked** (Settings → Punches, on at first). Overtime then
  counts only time inside after the shift.
- **Punching from the employee portal**, for power cuts or a broken device (Settings → Punches):
  each punch waits for HR approval (at first), counts at once, or the button is off. Portal punches
  are marked as such, with the phone's location if the employee allows it and the internet
  address, in Attendance → Corrections.
- **Punch alerts**: owners, admins and HR can get a notification for every punch on their
  computer, Android phone or iPhone, even when OpenTipsoi is closed (My account → Punch alerts,
  for each device, with a test button). They come by Web Push through the browser's own
  notification service, so the server needs internet access and the site an https address. On an
  iPhone, OpenTipsoi must be installed to the home screen first (iOS 16.4 or later). Punches a
  device sends late, after being offline, do not alert.
- **Install app**: a button at the bottom of the sidebar (and on the portal's home page) installs
  OpenTipsoi as an app; on an iPhone it says how to add it to the home screen.
- **Lighter on memory**: the server now uses about 70 MB instead of about 130 MB. The source map
  that cost about 60 MB is no longer loaded (it is still shipped beside the server, so a log's line
  number can be looked up), and idle database connections close after a minute. New images also
  keep a smaller young heap, for about 60 MB in all.
- API and webhooks: days have `away_minutes`, `has_portal_punch` and each punch's `direction`
  (in or out) and `portal`; month totals have `away_minutes`; corrections have `source` and
  `location`.

## 1.3.3

- Sign out and the language switch stay readable when the pointer is over them, in the sidebar
  and in the employee portal (they turned white on a light background).
- A "What's new" link next to the version in the sidebar opens this list of changes.

## 1.3.2

- Excel exports (daily and monthly attendance, job cards, punches) save in and out times as real
  Excel times, shown in the company's 12-hour or 24-hour format. They now sort, filter and add up
  as times instead of as text.
- **Backups you can limit and delete** (Settings → Updates → Database backups): choose how many to
  keep (14 at first), see how much space they take, and delete any one. Older backups are deleted
  after each new one; the newest backup from before an update is always kept.
- **Update checks keep working when GitHub's API limit is used up.** GitHub allows 60 unsigned
  API requests an hour per internet address, which a shared connection can use up. When the API
  refuses, OpenTipsoi reads the newest release from GitHub's public release pages instead. The
  download is checked against its signature as before.

## 1.3.1

- **12-hour clock with AM/PM**, now the default: times read "9:05 AM" and "6:30 PM" on every
  screen, in exports, on employees' phones and in email and SMS alerts. Companies that prefer
  "21:30" can pick **24-hour** under **Settings → Company → Time format**.
- Times are now picked as hour, minute and AM/PM (for shifts, missed punches and the daily
  summary), so they follow the same setting whatever the computer's own clock style.
- The "device offline" email gives the time in the company's time zone instead of UTC.
- `get_api_info` (`GET /api/v1`) includes the company's `time_format`.
- The running version is shown in small type at the bottom of the left menu.

## 1.3.0

- **Integrations** (left menu, owners and admins): connect ERPs, accounting software, CRMs,
  automation tools and AI assistants. See [API.md](API.md).
- **API keys** with permissions (employees, attendance, leave, payroll, devices), shown once and
  stored as a hash. Last use is recorded, and a revoked key stops at once.
- **REST API** at `/api/v1`, with an OpenAPI 3.1 description at `/api/v1/openapi.json`.
  - Employees: list, search, sync by `updated_since`, and add or change by employee number.
  - Punches with a cursor, so nothing is missed or copied twice.
  - Daily and monthly attendance, and today at a glance.
  - Leave: types, requests, balances, asking for leave and decisions.
  - Payroll months and payslips, devices, and missed punches.
- **Webhooks** for punches, employees, leave, missed punches, payroll and devices.
  - Signed the Standard Webhooks way.
  - Tried again for about three days, with a delivery log, **Send test** and **Send again**.
  - The same events can be read from `/api/v1/events` by software that cannot receive calls.
- **MCP server** at `/mcp`, so AI assistants (Claude Code, Cursor, Claude Desktop) can answer
  questions such as "who is late today?" and help with leave, using the key's permissions.
- Guide: new Bangla section on integrations.

## 1.2.1

- Today: the P205 picture now sits at the top left with the Devices box under it; "এক নজরে"
  is two columns on the right, with "Needs your attention" below it. On a phone, the summary and
  the attention list come first.
- Guide: Today section and screenshot updated.

## 1.2.0

- New logo: a fingerprint on black glass with the red glow of the P205's sensor (browser tab,
  phone icon, menu, sign-in page and portal).
- Today: the live punch feed is now drawn as the real Tipsoi Prompt P205 (light bar, cameras,
  blue screen, touch keypad and fingerprint sensor).
- Today: new "এক নজরে" (At a glance) strip: staff, this month's attendance, leave, coming
  holidays, payroll (owners and admins) and system health (owners: version, updates, backups,
  alerts). "Needs your attention" also lists staff who cannot punch yet, people on a device who
  are not employees, last month's payroll if it is not final, and a ready update.
- Guide: Today section and all screenshots updated.

## 1.1.0

- নির্দেশিকা (Guide): a setup and user guide in easy Bangla, with 36 screenshots, inside the app
  (left menu → নির্দেশিকা, and Settings → সেটআপ নির্দেশিকা). Also readable on GitHub (docs/GUIDE-BN.md).

## 1.0.3

- Change your sign-in email under My account (and in the employee portal); it asks for your password.
- Owners and admins can correct a team member's email under Settings → Team.

## 1.0.2

- MikroTik guide rewritten from a real install (hAP ax³, RouterOS 7.25): three containers,
  HTTPS through Caddy, devices on the office network, backups and restore.
- Release notes on the Updates page read as normal paragraphs.
- Quieter log at start-up.

## 1.0.1

- Going online: guide rewritten for HTTPS through Caddy on the office MikroTik router (no
  Cloudflare needed). Two-step sign-in stays optional.
- Roadmap updated.

## 1.0.0

First release.

- Devices: live punches from Tipsoi Prompt terminals, approval, enrolling people from the
  browser, reading the punches stored on a device, copying fingerprints and faces between devices.
- People, attendance, rosters, leave, payroll, payslips and the employee portal, in English and Bangla.
- Email and SMS alerts, two-step sign-in (optional), activity log.
- Updates from the web interface (Settings → Updates): signed downloads, a database backup
  before each one, automatic installs at a chosen hour, and going back by itself if a new
  version cannot start.
- Runs with Docker on a PC or server, or as containers on a MikroTik router with HTTPS.
