# Running OpenTipsoi on a MikroTik router

One of several ways to install OpenTipsoi; see [DEPLOY.md](DEPLOY.md) for PCs, VPSs and hosting services.

OpenTipsoi runs as three containers on the office router:

| Container | Image | Address | What it does |
|---|---|---|---|
| `opentipsoi-db` | `postgres:17-alpine` | 172.17.0.3 | The database |
| `opentipsoi` | `ghcr.io/saifulmd0/opentipsoi:latest` | 172.17.0.2 | The app; Tipsoi devices connect to it |
| `opentipsoi-caddy` | `caddy:2-alpine` | 172.17.0.4 | HTTPS for the website, with a free certificate it renews itself |

> Tested on a hAP ax³ (arm64, 1 GB RAM) with RouterOS 7.25.2 and a USB SSD, December 2026.
> Measured memory: database about 65 MB, app about 190 MB, Caddy about 30 MB.
> From 1.4.0 the app needs much less: about 70 MB after an in-app update, about 60 MB on a new
> image (measured in Docker on Linux, December 2026).
> Property names change between RouterOS versions; if a command is rejected, check it with
> `/console/inspect request=child path=container,add` or by typing it in WinBox's terminal with Tab.

## What you need

| | |
|---|---|
| RouterOS | v7.20 or later with the `container` package (`/system/package/print`) |
| Processor | arm64, arm (32-bit) or x86. `mipsbe`/`mmips`/`smips` models cannot run containers |
| RAM | 1 GB |
| Storage | A USB SSD or disk formatted **ext4**. Not the internal flash: it is too small, and the database would wear it out |
| Public IP and domain | Only for using it from outside the office: a fixed public IP, and a DNS **A record** (e.g. `tipsoi.example.com`) pointing to it. On Cloudflare, set it to "DNS only" |

Check the router:

```
/system/resource/print        # architecture-name, total-memory, version
/system/device-mode/print     # container: yes ?
/disk/print detail            # the USB disk (e.g. usb1), fs=ext4
```

If `container` is `no` in device-mode: `/system/device-mode/update container=yes`, then within
5 minutes press the reset button briefly or unplug the power. The router restarts with containers on.

To format a new disk (this erases it): `/disk/format-drive usb1 file-system=ext4 label=containers`.

## 1. Where images are kept

Downloads and unpacked images go on the USB disk, not the small internal flash:

```
/container/config/set layer-dir=usb1/opentipsoi/layers tmpdir=usb1/opentipsoi/tmp
```

## 2. Container network

A small network behind the router. Pick another range if 172.17.0.0/24 is already in use.

```
/interface/bridge/add name=containers
/ip/address/add address=172.17.0.1/24 interface=containers
/interface/veth/add name=veth-ot-app address=172.17.0.2/24 gateway=172.17.0.1
/interface/veth/add name=veth-ot-db address=172.17.0.3/24 gateway=172.17.0.1
/interface/veth/add name=veth-ot-caddy address=172.17.0.4/24 gateway=172.17.0.1
/interface/bridge/port/add bridge=containers interface=veth-ot-app
/interface/bridge/port/add bridge=containers interface=veth-ot-db
/interface/bridge/port/add bridge=containers interface=veth-ot-caddy
```

Port rules. Replace `192.168.88.1` with the router's office address and `WAN Static IP`
with an address list holding your public IP (or use `dst-address=<public IP>`):

```
# Traffic to the containers keeps its real sender address (needed for sign-in limits).
# Must come before the router's general masquerade rule.
/ip/firewall/nat/add chain=srcnat action=accept dst-address=172.17.0.0/24 place-before=0

# The website on the public IP, from outside and inside the office: HTTP and HTTPS to Caddy.
/ip/firewall/nat/add chain=dstnat action=dst-nat protocol=tcp dst-address-list="WAN Static IP" \
  dst-port=80,443 to-addresses=172.17.0.4

# Tipsoi devices on the office network connect to the router's own address, port 8088.
/ip/firewall/nat/add chain=dstnat action=dst-nat protocol=tcp dst-address=192.168.88.1 \
  dst-port=8088 to-addresses=172.17.0.2 to-ports=8088
```

## 3. Settings and storage

Choose a database password (`openssl rand -hex 24`) and a setup key (`openssl rand -hex 32`).
The setup key is asked for once, to create the owner account, and also encrypts stored email and
SMS passwords, so keep it safe. Anyone who can read the router's configuration can read
both, so keep router logins few.

```
/container/envs/add list=ot-db key=POSTGRES_USER value=opentipsoi
/container/envs/add list=ot-db key=POSTGRES_PASSWORD value=DB_PASSWORD
/container/envs/add list=ot-db key=POSTGRES_DB value=opentipsoi
/container/envs/add list=ot-db key=PGDATA value=/var/lib/postgresql/data/pgdata
/container/envs/add list=ot-db key=TZ value=Asia/Dhaka

/container/envs/add list=ot-app key=DATABASE_URL value="postgres://opentipsoi:DB_PASSWORD@172.17.0.3:5432/opentipsoi"
/container/envs/add list=ot-app key=ADMIN_API_TOKEN value=SETUP_KEY
/container/envs/add list=ot-app key=TRUST_PROXY value=172.17.0.4
/container/envs/add list=ot-app key=NIGHTLY_BACKUPS value=true
/container/envs/add list=ot-app key=DEFAULT_DEVICE_UTC_OFFSET_MINUTES value=360
/container/envs/add list=ot-app key=TZ value=Asia/Dhaka

/container/mounts/add list=ot-db-data src=usb1/opentipsoi/pgdata dst=/var/lib/postgresql/data
/container/mounts/add list=ot-app-data src=usb1/opentipsoi/data dst=/data
/container/mounts/add list=ot-caddy-data src=usb1/opentipsoi/caddy dst=/data
```

`TRUST_PROXY=172.17.0.4` lets only Caddy tell OpenTipsoi a visitor's real address.

## 4. The containers

RouterOS downloads the images itself (`ghcr.io/...` from GitHub, the others from Docker Hub).
Replace `tipsoi.example.com` with your domain.

```
/container/add name=opentipsoi-db remote-image=postgres:17-alpine interface=veth-ot-db \
  root-dir=usb1/opentipsoi/db-root envlists=ot-db mountlists=ot-db-data start-on-boot=yes \
  logging=yes restart-policy=always dns=172.17.0.1 \
  cmd="postgres -c shared_buffers=48MB -c max_connections=30 -c work_mem=4MB"

/container/add name=opentipsoi remote-image=ghcr.io/saifulmd0/opentipsoi:latest interface=veth-ot-app \
  root-dir=usb1/opentipsoi/app-root envlists=ot-app mountlists=ot-app-data start-on-boot=yes \
  logging=yes restart-policy=always dns=172.17.0.1 memory-max=400M

/container/add name=opentipsoi-caddy remote-image=caddy:2-alpine interface=veth-ot-caddy \
  root-dir=usb1/opentipsoi/caddy-root mountlists=ot-caddy-data start-on-boot=yes \
  logging=yes restart-policy=always dns=172.17.0.1 memory-max=150M \
  cmd="caddy reverse-proxy --from tipsoi.example.com --to 172.17.0.2:3000"
```

`dns=172.17.0.1` uses the router as the containers' DNS server (needs
`/ip/dns/set allow-remote-requests=yes`; otherwise use `dns=8.8.8.8`).

Wait until `/container/print` shows all three as stopped (downloaded and unpacked), then:

```
/container/start opentipsoi-db
/container/start opentipsoi
/container/start opentipsoi-caddy
/log/print where topics~"container"
```

Caddy gets the certificate within a minute ("certificate obtained successfully" in the log).
Without a domain, skip Caddy and the port 80/443 rule; use `http://172.17.0.2:3000` in the office.

## 5. Use it

- **Website:** `https://tipsoi.example.com` (or `http://172.17.0.2:3000` in the office). The first
  visit asks for the setup key to create the owner account.
- **Tipsoi devices:** in the device's network menu set the server to `ws://192.168.88.1:8088`
  (the router's office address). A new device appears as waiting for approval.

## Updates

**Settings → Updates** installs new versions of OpenTipsoi from inside the app, by hand or every
night by itself, after backing up the database ([UPDATING.md](UPDATING.md)). The container itself
is not replaced, so none of the steps above have to be repeated.

### Updating the image

Only when Settings → Updates says a version "needs a newer container image". The data stays in
`usb1/opentipsoi/data` and `pgdata`:

```
/container/stop opentipsoi
/container/remove [find name=opentipsoi]
# then the /container/add for opentipsoi from step 4 again, and:
/container/start opentipsoi
```

## Backups

With `NIGHTLY_BACKUPS=true` the app saves the database every night into
`usb1/opentipsoi/data/backups`, plus one before every update. The newest 14 are kept; change the
number, or delete one, under Settings → Updates → Database backups. Download them from there now
and then, and keep them somewhere else.

To restore one (this replaces everything in the database), copy it to
`usb1/opentipsoi/pgdata/restore.dump` (WinBox Files, or scp), then:

```
/container/stop opentipsoi
/container/shell opentipsoi-db cmd="dropdb -U opentipsoi opentipsoi && createdb -U opentipsoi opentipsoi && pg_restore --no-owner -U opentipsoi -d opentipsoi /var/lib/postgresql/data/restore.dump"
/container/start opentipsoi
/file/remove [find name="usb1/opentipsoi/pgdata/restore.dump"]
```

## Security checklist

- The router's own services (WinBox, WebFig, SSH, DNS) should not be open to the internet:
  keep the default firewall rule "drop all not coming from LAN" **enabled**, and allow only what
  you need before it (for example SSH from one fixed address).
- Container mode lets anyone with router admin rights run software on it; keep admin accounts few.
- Keep RouterOS updated.
