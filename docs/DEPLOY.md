# Installing OpenTipsoi

OpenTipsoi is one app (server + web interface) and a PostgreSQL database. It can run
almost anywhere that keeps a program running all the time.

## What every installation needs

1. **Always on.** Tipsoi devices hold a connection open and send each punch the moment it
   happens. If the server sleeps or is switched off, devices store punches and send them
   when it is back (to be confirmed on hardware), but the live screen stops.
2. **Reachable by the devices.** The device dials out to the server address you type into
   its network menu. Either:
   - `ws://<server>:8088`: a separate device port. Easiest on a PC, VPS or router.
   - `ws://<server>:3000/device`, or `wss://<your-domain>/device` behind HTTPS: the
     same port as the web interface. For hosting services that give an app one port.
3. **PostgreSQL 14 or newer.** Bundled with the Docker setup, or use a managed database.
4. **A long random admin key** (`ADMIN_API_TOKEN`), e.g. `openssl rand -hex 32`.

Ordinary shared hosting (cPanel/PHP) does not work: it does not keep programs running or
accept WebSocket connections on its own port.

## Which option?

| Where | Good for | Guide |
|---|---|---|
| Office PC or mini-PC (Windows, Mac, Linux) | One office, no monthly cost, works without internet | [Docker Compose](#docker-compose-pc-or-vps) |
| VPS | Several branches, access from anywhere | [Docker Compose](#docker-compose-pc-or-vps) |
| MikroTik router (arm64/arm/x86) | Offices that already have a capable MikroTik | [MIKROTIK.md](MIKROTIK.md) |
| App hosting service (Railway, Render, Fly.io, Coolify, CapRover, Dokku…) | No server to look after | [Hosting services](#app-hosting-services) |
| Any machine with Node.js, no Docker | Existing servers, custom setups | [Without Docker](#without-docker) |

## Docker Compose (PC or VPS)

Install Docker (Docker Desktop on Windows/Mac, Docker Engine on Linux), then:

```bash
git clone <this repository> opentipsoi && cd opentipsoi
cp .env.example .env
# Edit .env: set ADMIN_API_TOKEN and POSTGRES_PASSWORD (both long and random).
# On an office PC that colleagues should reach, also set API_BIND=0.0.0.0
docker compose up -d
```

- Interface: `http://localhost:3000` (or `http://<pc-address>:3000` with `API_BIND=0.0.0.0`).
- Devices: `ws://<pc-or-vps-address>:8088`.
- Updates: `git pull && docker compose up -d --build`. Data stays in the `db-data` volume.

**Office PC notes:** give the PC a fixed address on the network (a DHCP reservation in the
router), stop it from sleeping, and allow ports 8088 and 3000 through its firewall.
Docker Desktop must be set to start when you sign in.

**VPS notes:** 1 GB of RAM is plenty. Put the interface behind HTTPS (Caddy or nginx)
before using it from outside, and keep port 3000 closed to the public until then. For
devices in other offices, open port 8088 and use the device settings to restrict each
device to its office's public IP. Setting `DEVICE_PATH_SECRET` adds a secret to the address.

## App hosting services

Most services build straight from the `Dockerfile` in this repository. Choose a plan that:

- **does not sleep** when idle (many free tiers do, and devices would keep disconnecting);
- **supports WebSockets** (most do);
- offers **PostgreSQL**, or use a managed one from elsewhere.

Settings to add:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Connection string of the managed Postgres |
| `ADMIN_API_TOKEN` | Long random key |
| `DEVICE_PORT` | `0` (the service gives one port; the app reads it from `PORT`) |
| `TRUST_PROXY` | `true` (so device IP allowlists see the real address) |
| `DEVICE_PATH_SECRET` | Recommended, since the address is public |

Device address: `wss://<your-app-domain>/device/<DEVICE_PATH_SECRET>`.

> **Check first:** this needs the Tipsoi device to support `wss://` (encrypted WebSocket).
> That is not yet confirmed for the P205 ([LIVE-DEVICE-TEST.md](LIVE-DEVICE-TEST.md)).
> If it does not, choose a service that can also expose a plain TCP port and point the
> device at `ws://<host>:<that port>/device`, or use a PC, VPS or router instead.

## Without Docker

Needs Node.js 22+ and PostgreSQL 14+.

```bash
npm ci
npm run build
cp .env.example .env     # set DATABASE_URL, ADMIN_API_TOKEN; API_HOST=0.0.0.0 for network access
npm start
```

Keep it running with your system's service manager (systemd, pm2, NSSM on Windows).
Database tables are created and updated automatically at start.

## Backups

The Docker Compose setup includes a `backup` service. Every night at 02:00 (`BACKUP_HOUR`) it
saves the whole database to `./backups/opentipsoi-<date>.dump` and keeps 14 days
(`BACKUP_KEEP_DAYS`). It also makes one when it first starts. Change the folder with `BACKUP_DIR`.

The backups hold salaries and personal details: keep them private. Copy the folder to a second
place as well (another disk, a USB drive, cloud storage), because a backup on the same disk does
not survive that disk failing.

To restore one (this replaces everything currently in the database):

```bash
sh scripts/restore.sh backups/opentipsoi-2026-12-02-0200.dump
```

Without Docker, make the same kind of backup with
`pg_dump --format=custom --file=opentipsoi.dump "$DATABASE_URL"`.

## Email and SMS alerts

Under Settings → Alerts, enter your mail server (SMTP) and, for SMS, the sending link from your
SMS provider with `{to}` and `{message}` where the number and text go. Use "Send a test" to check.
Passwords and the SMS link are stored encrypted with a key made from `ADMIN_API_TOKEN`: if you change
that token, enter them again.

## Using it from phones (employee portal)

Employees sign in at the same address as staff and see only their own attendance, leave and
payslips. Staff create their accounts on each employee's page (Portal account). Until the server
is on the internet with HTTPS, the portal works only on the office network (set `API_BIND=0.0.0.0`
so other computers and phones on the network can reach it, and open `http://<this computer's IP>:3000`).

Before putting the web interface on the internet:

1. Put it behind HTTPS, for example Caddy: `caddy reverse-proxy --from hr.example.com --to localhost:3000`,
   and set `TRUST_PROXY=true`.
2. Turn on two-step sign-in (My account) for every owner, admin and HR account.
3. Keep the device port (8088) separate, or use the secret device path (`DEVICE_PATH_SECRET`).

## Upgrading

```bash
docker compose pull      # or: git pull && docker compose build
docker compose up -d
```

Database changes are applied automatically when the server starts. The backup service makes a
backup at start-up if there is none from that day; for extra safety, run
`docker compose exec backup sh -c 'pg_dump --format=custom --file=/backups/before-upgrade.dump'` first.
