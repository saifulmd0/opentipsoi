# Changes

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
