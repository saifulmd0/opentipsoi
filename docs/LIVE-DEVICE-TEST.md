# Live test with the real P205

Goal: confirm on real hardware what the simulator only assumes. Plan about one hour,
with someone standing at the device to change settings and punch on request.

Device: Tipsoi Prompt P205, serial `P20500042`, firmware M80 v3.16.1340 (build v5.3.5).

## Connecting the device to a development machine

The device dials out, so it needs a server address it can reach.

**Plan A: Cloudflare quick tunnel (no router changes).** This also answers whether the P205 can do `wss://`.

```bash
brew install cloudflared
npm run dev                                   # gateway on :8088
cloudflared tunnel --url http://localhost:8088
# prints https://<random>.trycloudflare.com
```

Device server URL: `wss://<random>.trycloudflare.com` (with `/<DEVICE_PATH_SECRET>` if set).

**Plan B: plain `ws://`, if the device cannot do TLS.** Run the server on a PC inside the
device's office. Forward TCP 8088 on that office's router to the PC only if devices from
other sites must reach it. Device URL: `ws://<pc-lan-ip>:8088`.
A tunnel that gives a raw TCP port (e.g. ngrok TCP) also works.

Before connecting, approve the device so it isn't held as pending:
`PATCH /api/devices/P20500042 {"status":"approved"}` (or connect once, then approve).
Run the server with `LOG_LEVEL=debug` so every raw message is logged.

## Checklist

| # | What to check | How | Why it matters |
|---|---|---|---|
| 1 | What the device sends as `CloudId` and as the Login `Token` | Debug log of the first connection | Decides whether `commPassword` / `allowSerialAsToken` are needed |
| 2 | Whether `wss://` works | Plan A connects or not | Without it, punches travel unencrypted, so a TLS proxy or VPN is needed |
| 3 | Time zone of `<Time>` | Punch at a known wall-clock time and compare with `rawTime` | Sets `utcOffsetMinutes` (360 if it is Dhaka time) |
| 4 | Clock sync | Does the device clock follow `ServerTime` in the KeepAlive reply? | If not, we need a set-time command |
| 5 | Re-sending punches | Stop the server, punch 3 times, start it again | If they arrive, nothing is lost during outages |
| 6 | Spellings of `AttendStat` and `Action` | Punch with face, finger, card, PIN | Face isn't in the spec's Action list |
| 7 | User download | `GET /api/devices/P20500042/users` (device has 10) | Name and card encodings |
| 8 | Bangla names | `PUT` a user with a Bangla name and check the device screen | Whether the display supports it |
| 9 | Add / delete user | `PUT` / `DELETE` a test user (ID 9001) | Check that the "No Certificates" rule matches |
| 10 | Remote enroll | `POST .../users/9001/enroll` with finger, face and card | Whether the device uses the `UserID` we send |
| 11 | Log photos | Is `<LogImage>` sent with face punches? | Storage sizing |
| 12 | History download | Try `GetFirstGlog` | Undocumented; may or may not respond |
| 13 | Reconnect | Unplug the network for 2 minutes, then reconnect | Idle timeout and reconnect behaviour |

Record the raw XML of each answer; it becomes test data for the simulator.

## Results: 2026-12-01, Tipsoi Prompt P205 (serial P20500042, firmware M80 v3.16.1340)

Connected through a Cloudflare quick tunnel (`wss://…trycloudflare.com`) to a development Mac.

| # | Question | Result |
|---|---|---|
| 1 | CloudId and Login token | Sends its **serial as CloudId**, then the **token we issued** at Login. Reports `TerminalType=F500` plus `ProductName=Tipsoi Prompt P205` and a `DeviceUID` |
| 2 | `wss://` | **Works** (public certificate, port 443, hostname) |
| 3 | Time zone of `<Time>` | **Local time** with a `Z` suffix. Each log also carries `UtcTimezoneMinutes=360`, which the server now uses |
| 3b | Time format | **Not zero-padded**: `2026-12-1-T21:11:13Z` (parser fixed) |
| 4 | Clock | Within 1 s of the server. KeepAlive every ~60 s |
| 5 | Re-sending | **Yes.** Punches made while the server was down arrived in order within 6 s of reconnecting; acknowledged ones were not re-sent |
| 6 | Spellings | `AttendStat` like `DutyOff` (no space), chosen by time of day, not by person. `Action`: `FP`, `CD` |
| 6b | Failed verifications | Not reported (`UseFailLog=0` in device info) |
| 7 | User download | Works with `GetNextUserData` and `GetNextUserDataExt`. Name: UTF-16LE base64 with a trailing NUL. Card: base64 little-endian (731774) |
| 8 | Bangla names | Stored and read back intact, but the **screen shows boxes**. Send English names to devices |
| 9 | Add / delete user | Works (`AllowNoCertificate=Yes` for a person with no credential yet) |
| 10 | Remote enroll | Works. Answers `MenuProcessing` while the menu is open; when done it sends `AdminLog_v2` `Action=BackupFP` |
| 12 | `GetFirstGlog` | Exists but answers `Invalid Param` to every parameter set we tried: BeginTime/EndTime, StartTime/EndTime, FromTime/ToTime, BeginLogID/EndLogID |
| 13 | Busy device | While someone is in the menu (or right after enrollment) the device **ignores commands silently**. Reads are retried |

Extra fields seen: `UserPeriod_Used/Start/End` on users, `QRCount` in status, and in device info
`UtcTimezoneMinutes`, `FaceEngineUseAntispoofing`, `SoundVolume`, `ShowRealtimeCamera`, `UseFailLog`.
