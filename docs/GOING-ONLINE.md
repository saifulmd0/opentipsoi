# Putting OpenTipsoi online

So staff can open the employee portal on their phones from anywhere, and owners can check
attendance away from the office. Once it is online, salaries and personal details can be
reached from the internet, so do the safety steps first.

The way described here uses a **Cloudflare Tunnel**: the server connects out to Cloudflare, so no
port is opened on the office router, the address works even if the office internet has no fixed
IP, and HTTPS is handled by Cloudflare. It needs a free Cloudflare account and a domain whose DNS
is on Cloudflare.

## 1. Safety first (5 minutes)

1. Sign in as the owner. Under **My account**, set up two-step sign-in with an authenticator app.
2. Under **Settings → Company**, tick **Require two-step sign-in for owners, admins and HR**.
   Every staff account must then set it up at its next sign-in. Employees' portal accounts are
   not forced, but they see only their own data.
3. Make sure no account still has a weak or shared password (Settings → Team).
4. Check that nightly backups are being made (`backups/` folder) and copied somewhere else.

## 2. Create the tunnel (in the Cloudflare dashboard)

1. Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared. Name it `opentipsoi`.
2. On the "Install connector" step, copy the token: the long text after `--token` in the
   command shown. Do not share it; anyone with it can run your tunnel.
3. Add **public hostnames**:

   | Public hostname | Service | What it is for |
   |---|---|---|
   | `hr.example.com` | HTTP `server:3000` | The website and employee portal |
   | `device.example.com` | HTTP `server:8088` | Tipsoi devices outside the office (optional) |

   Use your own domain. `server` is the name of the OpenTipsoi service in docker-compose.

## 3. Start it

Add two lines to `.env`:

```
CLOUDFLARE_TUNNEL_TOKEN=<the token you copied>
TRUST_PROXY=true
```

`TRUST_PROXY=true` lets OpenTipsoi see each visitor's real address (for sign-in limits) and
mark the sign-in cookie as HTTPS-only. Then:

```bash
docker compose --profile online up -d
```

Open `https://hr.example.com` from a phone on mobile data. Staff sign in with their email, or
employees with their employee number. On Android and iPhone they can "Add to home screen" to
use it like an app.

## 4. Devices (optional)

Devices in the office can keep using the local address (`ws://<this computer>:8088`). For a
device somewhere else, set its server address to `wss://device.example.com` (the P205 supports
`wss://`). This replaces the temporary trycloudflare.com address, which changes every time it
restarts. Consider also setting `DEVICE_PATH_SECRET` and an IP allowlist on the device's page.

## Turning it off

```bash
docker compose stop tunnel
```

The website is then reachable only on this computer (or the office network, with
`API_BIND=0.0.0.0`) again. Nothing else changes.

## Without Cloudflare

Any HTTPS reverse proxy works. With Caddy on a server that has a public IP and ports 80 and
443 forwarded to it:

```
hr.example.com {
  reverse_proxy localhost:3000
}
```

Set `TRUST_PROXY=true` in that case too.
