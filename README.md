# OpenTipsoi

**বাংলা নির্দেশিকা:** সেটআপ ও ব্যবহারের পুরো নির্দেশিকা, ছবিসহ: [docs/GUIDE-BN.md](docs/GUIDE-BN.md) (অ্যাপের ভেতরেও **নির্দেশিকা** মেনুতে আছে)।

Open-source attendance and HR management for **Tipsoi Prompt** biometric terminals
(face, fingerprint, card and PIN), running as a self-hosted web app.

Tipsoi devices can be bought outright, but the official software is a monthly
subscription. Tipsoi also publishes a WebSocket SDK for customers who want to run
their own software; OpenTipsoi is built on that SDK.

> Status: **v1 feature-complete, in testing.** It runs against a real Tipsoi P205. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for what is done and what is left.

## What it does

- **Devices:** live punches, approve devices, add and enroll people (finger, face, card) from the browser,
  read back every punch stored on a device (history from before it was connected), and copy a
  person's fingerprints and face to another device without enrolling again.
- **People:** employees with English and Bangla names, branches, departments, line managers,
  photos and documents, bulk import from Excel.
- **Attendance:** shifts (including night shifts), rotating rosters, holidays, late, early leave,
  half days, overtime, hand-added punches with approval; daily, monthly and job-card reports, Excel export.
- **Leave:** leave types with Bangladesh Labour Act defaults, balances that build up and carry over,
  requests with line manager and HR approval.
- **Payroll:** salary parts, salaries that change from a date, deductions for absence and lateness,
  overtime pay, bonuses, advances and loans, provident fund, payslips, bank and mobile-wallet lists.
- **Employee portal:** staff see their attendance, ask for leave and get payslips on their phone, in Bangla or English.
- **Alerts:** email and SMS for leave, payslips, a daily summary, "not in yet", and devices that go offline.
- **Security:** roles (owner, admin, HR, employee), optional two-step sign-in, activity log, nightly backups.
- **Updates:** new versions install from Settings → Updates, by hand or automatically
  ([docs/UPDATING.md](docs/UPDATING.md)).

## How it works

```
 Tipsoi P205 ──(ws:// or wss://, dials out)──▶ OpenTipsoi server ──▶ PostgreSQL
                                                  │
 Browser (HR, managers, employees) ◀──── HTTPS ───┘
```

The terminal is the WebSocket **client**: you type the server's address into the
device menu and it connects out, re-connecting every 10 seconds if the link drops.
No PC needs to sit next to the device. The server can be a cheap VPS or any machine
the device can reach.

## Repository layout

| Path | What it is |
|------|------------|
| `packages/protocol` | Encoder/decoder for the Tipsoi XML-over-WebSocket protocol: names (UTF-16 base64), card numbers, device timestamps |
| `apps/server` | Device gateway (register/login, punches, admin logs, one-at-a-time command queue) and the admin API |
| `apps/server/src/sim` | A simulated P205 for tests and local development |
| `apps/server/src/attendance` | Attendance worked out from punches (pure, tested) |
| `apps/server/src/leave`, `src/payroll`, `src/notify` | Leave balances, pay calculation, email and SMS alerts |
| `apps/web` | The web interface (React): staff screens and the employee portal |
| `docs/` | Roadmap, live-device test plan, open questions for Tipsoi |

## Try it in 2 minutes (no device needed)

Requirements: Node.js 22+ and Docker Desktop (running).

```bash
cp .env.example .env
# Put a long random value in ADMIN_API_TOKEN, e.g. the output of: openssl rand -hex 32
# If port 5432 is already used on your machine, set POSTGRES_PORT=5433 and use :5433 in DATABASE_URL.
npm install
npm run demo
```

`npm run demo` starts the database, the server and a simulated Tipsoi P205 with eight
staff. Then:

1. Open http://localhost:3000. The first visit asks you to set up the owner account, using
   your `ADMIN_API_TOKEN` as the setup key. After that everyone signs in with email and password;
   add HR staff and admins under Settings → Team.
2. Today shows "A new device, SIM-0001, is asking to connect". Open it and press **Approve**.
3. Within 10 seconds the device comes online, its people are read in, and a punch
   arrives every 15 seconds on the live screen.
4. On the device page, add a person, start an enrollment, or remove someone.
   On Punches, filter a day and download it as an Excel file.

Stop everything with Ctrl+C.

## Development

```bash
docker compose up -d db
npm run dev        # server: devices on :8088, interface and API on 127.0.0.1:3000
npm run dev:web    # interface with hot reload on :5173 (optional)
npm run sim -- --serial SIM-0002 --punch-every 20
npm test
```

## Installing

OpenTipsoi runs anywhere that keeps a program running: an office PC, a VPS, a MikroTik
router, or an app hosting service. Shared cPanel hosting does not work, because devices
need an always-on server. See **[docs/DEPLOY.md](docs/DEPLOY.md)**.

The quickest real install, on any machine with Docker:

```bash
cp .env.example .env      # set ADMIN_API_TOKEN and POSTGRES_PASSWORD
docker compose up -d
```

Images are built for amd64, arm64 and 32-bit arm (`ghcr.io/saifulmd0/opentipsoi`).
After that, update from **Settings → Updates** ([docs/UPDATING.md](docs/UPDATING.md)).

## Connecting a real device

1. In the device's network menu, set the server address to `ws://<server-address>:8088`,
   or `ws(s)://<server-address>/device` when the app shares one port with the web interface.
2. The device appears in the interface as waiting for approval. Approve it.
3. Optional but recommended: in the device settings, allow only the office's public IP.

## Security notes

The Tipsoi protocol's own authentication is weak. The P205 sends its serial number
(printed on the label) where a password is expected. OpenTipsoi adds:

- **Admin approval** before a new serial may log in.
- **Per-device IP allowlist** (`allowedIps`).
- **Secret URL path** (`DEVICE_PATH_SECRET`).
- **Punches acknowledged only after they are saved**, and re-sent punches are never counted twice.

- **Accounts and roles:** owner, admin, HR and employee; salaries are hidden from HR unless an owner allows it.
- **Two-step sign-in** with any authenticator app. Off by default; each person can turn it on
  under My account, and an owner can require it for staff (Settings → Company).
- **Activity log** of every change, and passwords for email and SMS stored encrypted.

The web interface listens on this computer only unless `API_BIND=0.0.0.0` is set. To put it
online for staff's phones, follow [docs/GOING-ONLINE.md](docs/GOING-ONLINE.md) (HTTPS with
automatic certificates through Caddy, on a MikroTik router or any server).

## License

OpenTipsoi is free software under the [GNU Affero General Public License v3.0 or later](LICENSE).
If you run a modified version for others over a network, you must share your changes.

"Tipsoi" is a trademark of its owner. OpenTipsoi is an independent project. It is not
affiliated with or endorsed by Tipsoi or Inovace Technologies.

The fingerprint in the logo is from [Microsoft Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons)
(MIT License, Copyright (c) 2020 Microsoft Corporation).

`Resources/` contains the WebSocket SDK protocol document and Python demo that Tipsoi
provides to device owners, included for reference. They remain the property of their authors.
