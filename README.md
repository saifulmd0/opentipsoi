<p align="center">
  <img src="apps/web/public/favicon.svg" width="88" height="88" alt="OpenTipsoi logo">
</p>

<h1 align="center">OpenTipsoi</h1>

<p align="center">
  <strong>Attendance, leave and payroll for Tipsoi Prompt biometric terminals.</strong><br>
  Free and open source. Runs on your own server, even your office router. In Bangla and English.
</p>

<p align="center">
  <a href="https://github.com/saifulmd0/opentipsoi/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/saifulmd0/opentipsoi?color=006a4e&label=release"></a>
  <a href="https://github.com/saifulmd0/opentipsoi/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saifulmd0/opentipsoi/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0b3327"></a>
  <img alt="Docker: amd64, arm64, arm/v7" src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64%20%7C%20arm%2Fv7-2496ed">
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#try-it-in-2-minutes-no-device-needed">Try the demo</a> ·
  <a href="#watch-the-one-minute-intro">Intro video</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="docs/GUIDE-BN.md">বাংলা নির্দেশিকা</a> ·
  <a href="docs/CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/media/hero.jpg" alt="OpenTipsoi: the Today screen with live punches on a drawing of the Tipsoi P205, and the employee portal in Bangla on a phone">
</p>

> **বাংলায়:** সেটআপ ও ব্যবহারের পুরো নির্দেশিকা, ছবিসহ: [docs/GUIDE-BN.md](docs/GUIDE-BN.md)।
> অ্যাপের ভেতরেও বাম মেনুর **নির্দেশিকা**-তে আছে।

## Watch the one-minute intro

<a href="docs/media/intro.mp4"><img src="docs/media/intro-poster.jpg" alt="Play the one-minute OpenTipsoi intro video, narrated in Bangla" width="100%"></a>

<sub>Narrated in Bangla. Opens the video file on GitHub; you can also download it from there.</sub>

## Why OpenTipsoi

Tipsoi Prompt terminals (face, fingerprint, card and PIN) can be bought outright, but the
official software is a monthly subscription. Tipsoi also publishes a WebSocket SDK for
customers who want to run their own software. OpenTipsoi is built on that SDK, so the device
you already own talks to a server you control, and your staff data never leaves it.

**Status:** version 1.2, in daily use with a real Tipsoi P205. See the
[roadmap](docs/ROADMAP.md) for what is done and what is next.

## Features

<table>
<tr>
<td width="50%" valign="top">

**Devices**<br>
Live punches the moment they happen. Approve new devices, add and enrol people (finger, face,
card) from the browser, read back every punch stored on a device, and copy a person's
fingerprints and face to another device without enrolling again.

</td>
<td width="50%" valign="top">

**Attendance**<br>
Shifts (including night shifts), rotating rosters and holidays. Late, early leave, half days
and overtime worked out for you. Daily, monthly and job-card reports, printable and in Excel.
Hand-added punches go through approval.

</td>
</tr>
<tr>
<td valign="top">

**People**<br>
Employees with English and Bangla names, branches, departments, line managers, photos and
documents. Bulk import from Excel.

</td>
<td valign="top">

**Leave**<br>
Leave types with Bangladesh Labour Act defaults, balances that build up and carry over, and
requests approved by the line manager and HR.

</td>
</tr>
<tr>
<td valign="top">

**Payroll**<br>
Salary parts and salaries that change from a date, deductions for absence and lateness,
overtime pay, bonuses, advances and loans, provident fund, payslips, bank and mobile-wallet lists.

</td>
<td valign="top">

**Employee portal**<br>
Staff see their own attendance, ask for leave and get payslips on their phone, in Bangla or
English. It installs like an app.

</td>
</tr>
<tr>
<td valign="top">

**Alerts**<br>
Email and SMS for leave, payslips, a daily summary, "not in yet", and devices that go offline.

</td>
<td valign="top">

**Safe to run**<br>
Roles (owner, admin, HR, employee), optional two-step sign-in, an activity log, nightly
backups, and one-click updates from Settings, by hand or automatically.

</td>
</tr>
<tr>
<td colspan="2" valign="top">

**Connects to your other software**<br>
A REST API with an OpenAPI description, signed webhooks and an MCP server. ERPs (ERPNext, Odoo),
accounting, CRMs, Zapier, n8n and AI assistants such as Claude can read attendance, leave and
payroll, add employees and handle leave, each with its own key and permissions.
[API guide](docs/API.md)

</td>
</tr>
</table>

## Screenshots

The pictures use a demo company with made-up people.

| | |
|---|---|
| ![Device page: people on the device and how each one can punch](docs/media/device.jpg) | ![Daily attendance with filters for late, absent and missed punches](docs/media/attendance-daily.jpg) |
| **Devices.** Everyone on a terminal, how they punch, and enrolment from the browser. | **Daily attendance.** In, out, worked, late and overtime for every person. |
| ![Monthly attendance for the whole company](docs/media/attendance-month.jpg) | ![One person's job card for the month](docs/media/jobcard.jpg) |
| **Monthly report.** One line per person, ready to print or download as Excel. | **Job card.** One person's month, day by day. |
| ![Leave requests waiting for a decision](docs/media/leave.jpg) | ![Payroll for a month, with earnings, deductions and net pay](docs/media/payroll-run.jpg) |
| **Leave.** Requests, balances and Bangladesh Labour Act leave types. | **Payroll.** Worked out from attendance, leave, overtime and loans. |

<p align="center">
  <img src="docs/media/portal-home-en.jpg" width="260" alt="Employee portal home in English on a phone">
  &nbsp;&nbsp;&nbsp;
  <img src="docs/media/portal-leave-bn.jpg" width="260" alt="Employee portal leave page in Bangla on a phone">
  <br><em>The employee portal on a phone, in English and in Bangla.</em>
</p>

## How it works

```mermaid
flowchart LR
  D["Tipsoi P205<br>(face, finger, card)"] -- "WebSocket, dials out" --> S["OpenTipsoi server"]
  S --> P[("PostgreSQL")]
  B["Browser and phones<br>(owner, HR, staff)"] -- HTTPS --> S
```

The terminal is the WebSocket **client**: you type the server's address into the device menu
and it connects out, reconnecting every 10 seconds if the link drops. No PC needs to sit next
to the device. The server can be a small VPS, an office PC, or a MikroTik router with containers.

## Install

OpenTipsoi runs anywhere that keeps a program running: an office PC, a VPS, a MikroTik router,
or an app hosting service. Shared cPanel hosting does not work, because devices need an
always-on server.

The quickest real install, on any machine with Docker:

```bash
cp .env.example .env      # set ADMIN_API_TOKEN and POSTGRES_PASSWORD
docker compose up -d
```

Images are built for amd64, arm64 and 32-bit arm (`ghcr.io/saifulmd0/opentipsoi`).

| Guide | What it covers |
|---|---|
| [docs/DEPLOY.md](docs/DEPLOY.md) | Every way to install: Docker, a VPS, an office PC |
| [docs/MIKROTIK.md](docs/MIKROTIK.md) | Running it in containers on a MikroTik router |
| [docs/GOING-ONLINE.md](docs/GOING-ONLINE.md) | HTTPS with automatic certificates so staff can use their phones |
| [docs/UPDATING.md](docs/UPDATING.md) | Updates from Settings → Updates, by hand or automatically |
| [docs/API.md](docs/API.md) | Connecting ERPs, CRMs, automation tools and AI assistants: REST API, webhooks, MCP |
| [docs/GUIDE-BN.md](docs/GUIDE-BN.md) | The full user guide in easy Bangla, with screenshots |

### Connecting a device

1. In the device's network menu, set the server address to `ws://<server-address>:8088`,
   or `ws(s)://<server-address>/device` when the app shares one port with the web interface.
2. The device appears in OpenTipsoi as waiting for approval. Approve it.
3. Recommended: in the device settings, allow only the office's public IP.

## Try it in 2 minutes (no device needed)

Requirements: Node.js 22+ and Docker Desktop (running).

```bash
cp .env.example .env
# Put a long random value in ADMIN_API_TOKEN, e.g. the output of: openssl rand -hex 32
# If port 5432 is already used on your machine, set POSTGRES_PORT=5433 and use :5433 in DATABASE_URL.
npm install
npm run demo
```

`npm run demo` starts the database, the server and a simulated Tipsoi P205 with eight staff. Then:

1. Open http://localhost:3000. The first visit asks you to set up the owner account, using
   your `ADMIN_API_TOKEN` as the setup key. After that everyone signs in with email and
   password; add HR staff and admins under Settings → Team.
2. Today shows "A new device, SIM-0001, is asking to connect". Open it and press **Approve**.
3. Within 10 seconds the device comes online, its people are read in, and a punch arrives
   every 15 seconds on the live screen.
4. On the device page, add a person, start an enrolment, or remove someone. On Punches,
   filter a day and download it as an Excel file.

Stop everything with Ctrl+C.

## Security

The Tipsoi protocol's own authentication is weak: the P205 sends its serial number (printed on
the label) where a password is expected. OpenTipsoi adds:

- **Admin approval** before a new serial may connect, a **per-device IP allowlist**, and an
  optional **secret URL path** (`DEVICE_PATH_SECRET`).
- **Punches acknowledged only after they are saved**, and re-sent punches never counted twice.
- **Roles** for owner, admin, HR and employee. Salaries are hidden from HR unless an owner allows it.
- **Two-step sign-in** with any authenticator app: off by default, and an owner can require it for staff.
- An **activity log** of every change. Email and SMS passwords are stored encrypted.
- **API keys** for other software have their own permissions, are stored only as a hash, and can
  be revoked at once. Webhooks are signed and never sent to the server itself.

The web interface listens on this computer only unless `API_BIND=0.0.0.0` is set. To put it
online, follow [docs/GOING-ONLINE.md](docs/GOING-ONLINE.md).

## Development

```bash
docker compose up -d db
npm run dev        # server: devices on :8088, interface and API on 127.0.0.1:3000
npm run dev:web    # interface with hot reload on :5173 (optional)
npm run sim -- --serial SIM-0002 --punch-every 20
npm test
```

| Path | What it is |
|------|------------|
| `packages/protocol` | Encoder and decoder for the Tipsoi XML-over-WebSocket protocol |
| `apps/server` | Device gateway (register, login, punches, a one-at-a-time command queue) and the API |
| `apps/server/src/sim` | A simulated P205 for tests and local development |
| `apps/server/src/attendance` | Attendance worked out from punches (pure, tested) |
| `apps/server/src/leave`, `src/payroll`, `src/notify` | Leave balances, pay, email and SMS alerts |
| `apps/server/src/integrations` | The public API, webhooks and MCP server, all made from one list of operations |
| `apps/web` | The web interface (React): staff screens and the employee portal |
| `docs/` | Install guides, roadmap, live-device test plan, the Bangla guide |

## License

OpenTipsoi is free software under the [GNU Affero General Public License v3.0 or later](LICENSE).
If you run a modified version for others over a network, you must share your changes.

"Tipsoi" is a trademark of its owner. OpenTipsoi is an independent project. It is not
affiliated with or endorsed by Tipsoi or Inovace Technologies.

The fingerprint in the logo is from [Microsoft Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons)
(MIT License, Copyright (c) 2020 Microsoft Corporation).

`Resources/` contains the WebSocket SDK protocol document and Python demo that Tipsoi provides
to device owners, included for reference. They remain the property of their authors.
