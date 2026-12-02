# Changes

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
