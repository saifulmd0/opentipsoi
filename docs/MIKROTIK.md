# Running OpenTipsoi on a MikroTik router

One of several ways to install OpenTipsoi; see [DEPLOY.md](DEPLOY.md) for PCs, VPSs and hosting services.

OpenTipsoi runs as two containers on the office router: the app and its PostgreSQL
database. The Tipsoi devices on the office network connect to it directly, so
nothing has to be opened to the internet.

> Status: written from MikroTik's container documentation (help.mikrotik.com, April 2026)
> and tested with the same images in Docker. **Not yet tested on a real MikroTik.**
> Property names have changed between RouterOS versions; if a command is rejected,
> type it up to the property and press `?` / Tab to see what your version calls it.

## What you need

| | |
|---|---|
| RouterOS | Latest v7 with the `container` package |
| Processor | arm64, arm (32-bit) or x86. `mipsbe`/`mmips`/`smips` models cannot run containers |
| RAM | 1 GB recommended. Measured use: app about 110 MB, database about 30 MB |
| Storage | A USB SSD or NVMe disk. Not the internal flash: the database writes constantly and would wear it out |
| Physical access | Once, to confirm container mode with the reset button or a power cycle |

Check your router:

```
/system/resource/print        # architecture-name, total-memory, version
/disk/print                   # the USB/NVMe disk name, e.g. usb1
/system/package/print         # is "container" installed?
/system/device-mode/print     # container: yes/no
/disk/print detail            # the USB disk's file system
```

The container disk must use a Linux file system (ext4). FAT32/exFAT, which most USB
drives ship with, cannot hold container files. Formatting erases the disk:

```
/disk/format-drive usb1 file-system=ext4 label=containers
```

(Check the exact options with `/disk/format-drive ?` on your version.)

## 1. Build the image files (on a computer with Docker)

```bash
npm run image:router -- arm64     # or: arm, x86 (match architecture-name)
```

This creates `router-images/opentipsoi-arm64.tar` and `router-images/postgres-arm64.tar`.
Upload both to the router's disk (WinBox or WebFig → Files, or `scp`), e.g. into `usb1/`.

## 2. Turn on containers (once, needs someone at the router)

Install the `container` package for your RouterOS version (System → Packages, or
upload the .npk from MikroTik's "extra packages" download and reboot). Then:

```
/system/device-mode/update container=yes
```

Within 5 minutes, press the router's reset button briefly or unplug its power.
The router reboots with container mode on.

## 3. Container network

Both containers sit on their own small network behind the router. Pick another
range if 172.17.0.0/24 is already used in your office.

```
/interface/veth/add name=veth-opentipsoi address=172.17.0.2/24 gateway=172.17.0.1
/interface/veth/add name=veth-opentipsoi-db address=172.17.0.3/24 gateway=172.17.0.1
/interface/bridge/add name=containers
/ip/address/add address=172.17.0.1/24 interface=containers
/interface/bridge/port add bridge=containers interface=veth-opentipsoi
/interface/bridge/port add bridge=containers interface=veth-opentipsoi-db
/ip/firewall/nat/add chain=srcnat action=masquerade src-address=172.17.0.0/24
```

## 4. Settings and storage

Choose two secrets first, for example with `openssl rand -hex 24`:
a database password and an admin key (the key you sign in with).
Anyone who can read the router's configuration can read these, so keep router logins tight.

```
/container/envs/add list=opentipsoi-db key=POSTGRES_USER value=opentipsoi
/container/envs/add list=opentipsoi-db key=POSTGRES_PASSWORD value=DB_PASSWORD
/container/envs/add list=opentipsoi-db key=POSTGRES_DB value=opentipsoi
/container/envs/add list=opentipsoi-db key=PGDATA value=/var/lib/postgresql/data/pgdata

/container/envs/add list=opentipsoi key=DATABASE_URL value="postgres://opentipsoi:DB_PASSWORD@172.17.0.3:5432/opentipsoi"
/container/envs/add list=opentipsoi key=ADMIN_API_TOKEN value=ADMIN_KEY
/container/envs/add list=opentipsoi key=DEFAULT_DEVICE_UTC_OFFSET_MINUTES value=360

/container/mounts/add list=opentipsoi-db-data src=usb1/opentipsoi/pgdata dst=/var/lib/postgresql/data
```

## 5. Create and start the containers

```
/container/add file=usb1/postgres-arm64.tar interface=veth-opentipsoi-db root-dir=usb1/opentipsoi/db-root \
  envlist=opentipsoi-db mountlists=opentipsoi-db-data name=opentipsoi-db start-on-boot=yes logging=yes \
  cmd="postgres -c shared_buffers=32MB -c max_connections=20 -c work_mem=2MB"

/container/add file=usb1/opentipsoi-arm64.tar interface=veth-opentipsoi root-dir=usb1/opentipsoi/app-root \
  envlist=opentipsoi name=opentipsoi start-on-boot=yes logging=yes

/container/print              # wait until both show status=stopped (extraction done)
/container/start opentipsoi-db
/container/start opentipsoi
/log/print where topics~"container"
```

## 6. Use it

- **Admin interface** from a computer on the office network: `http://172.17.0.2:3000`
- **Tipsoi devices**: in the device's network menu set the server to `ws://172.17.0.2:8088`.
  The device appears in the interface as waiting for approval.

If office computers cannot reach 172.17.0.2, your firewall's forward chain is
probably blocking it; allow traffic from the LAN to 172.17.0.0/24.

### From outside the office

- **Admin interface**: use a VPN on the same router (WireGuard, or ZeroTier if you already use it)
  instead of a port forward.
  The admin interface only has a shared key until user accounts arrive.
- **Devices at other branches** (only if needed): forward one port to the gateway, set
  `DEVICE_PATH_SECRET`, and limit each device to its branch's IP in the device settings:

  ```
  /ip/firewall/nat/add chain=dstnat action=dst-nat in-interface-list=WAN protocol=tcp \
    dst-port=8088 to-addresses=172.17.0.2 to-ports=8088
  ```

## Updating

Build a new image file, upload it, then remove and re-add the `opentipsoi` container
(step 5) with the new file. Data lives in the database container and its disk folder,
so it is kept. Do not delete `usb1/opentipsoi/pgdata`.

## Backups

Until automatic backups exist, take a database dump now and then:

```
/container/shell opentipsoi-db
pg_dump -U opentipsoi opentipsoi > /var/lib/postgresql/data/backup.sql
exit
```

Then copy `usb1/opentipsoi/pgdata/backup.sql` off the router.

## Security checklist

- The router's own login page should not be reachable from the internet
  (IP → Services: limit `www`/`winbox`/`ssh` to the office network or the VPN).
- Container mode lets anyone with router admin rights run software on it; keep admin accounts few.
- Keep RouterOS updated.
