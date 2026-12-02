# Putting OpenTipsoi online

So staff can open the employee portal on their phones from anywhere, and owners can check
attendance away from the office. Once it is online, salaries and personal details can be
reached from the internet, so read the safety notes first.

What you need:

- A machine with a **fixed public IP** that runs OpenTipsoi: the office MikroTik router
  ([MIKROTIK.md](MIKROTIK.md)) or any server.
- A **domain name** (for example `tipsoi.example.com`) with an **A record** pointing to that IP.
  If the DNS is on Cloudflare, set the record to "DNS only" (grey cloud).
- Ports **80 and 443** reaching the machine (on a MikroTik: the dst-nat rules in MIKROTIK.md).

HTTPS is handled by [Caddy](https://caddyserver.com), which gets and renews a free Let's
Encrypt certificate by itself. Port 80 is needed for that, and it sends visitors on to HTTPS.

## Safety notes

1. Use strong, unshared passwords for every staff account (Settings → Team).
2. Two-step sign-in is **off by default**. Each person can turn it on under **My account**, and an
   owner can require it for owners, admins and HR under **Settings → Company**. It is worth it
   for anyone who can see salaries.
3. Sign-in attempts are limited per address, so passwords cannot be guessed quickly.
4. Keep backups: Settings → Updates → Database backups (nightly on a router), and download one now and then.
5. Keep OpenTipsoi updated (Settings → Updates; it can install new versions by itself at night).

## On a MikroTik router

Follow [MIKROTIK.md](MIKROTIK.md); its "HTTPS" section adds the Caddy container and the port rules.

## On a server with Docker

Add a Caddy service next to OpenTipsoi in `docker-compose.yml`:

```yaml
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    command: caddy reverse-proxy --from tipsoi.example.com --to server:3000
    ports: ["80:80", "443:443"]
    volumes: ["caddy-data:/data"]
```

(and `caddy-data:` under `volumes:`). In `.env`, set `TRUST_PROXY=true` so OpenTipsoi sees
visitors' real addresses for its sign-in limits and marks the sign-in cookie HTTPS-only.

## Devices

Devices in the office keep using the local address (`ws://<server>:8088`). A device elsewhere
can use `wss://tipsoi.example.com/device`. Consider setting `DEVICE_PATH_SECRET` and an IP
allowlist on the device's page in that case.

## Turning it off

Remove the port 80/443 forwarding (or stop Caddy). Nothing else changes.
