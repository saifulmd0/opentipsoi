# Questions for Tipsoi / Inovace

Gaps found in "Tipsoi P-40 WebSocket SDK Communication Protocol" and the Python demo (June 2026).

1. ~~Downloading log history~~: **solved on hardware, 2026-12-02.** The parameter is `BeginLogPos`
   (a log position, starting at 0), not a time range. `GetFirstGlog <BeginLogPos>0</BeginLogPos>`
   returns the oldest log; `GetNextGlog <BeginLogPos>n</BeginLogPos>` returns log n; `Result=Fail` after
   the last. Optional `StartTime`/`EndTime` (format `2026-11-01-T00:00:00Z`, device local time) on
   GetFirstGlog jump to the first log in that range. `GetGlogPosInfo` returns `LogCount`, `StartPos`,
   `MaxCount` (150000 on a P205). Found through the related M50/AMT terminal protocol.
   Templates: `GetFingerData` (`UserID`, `FingerNo`) and `GetFaceData` (`UserID`) return base64
   `FingerData` (~1.9 KB) and `FaceData` (~37 KB); `SetFingerData`/`SetFaceData` write them (not yet
   tried, needs a second device). Original question:
   **Downloading log history (most important).** A P205 answers `GetFirstGlog` / `GetNextGlog` with
   `Result=Invalid Param`, so the commands exist. Which parameters do they take, and in what format?
   We tried BeginTime/EndTime, StartTime/EndTime, FromTime/ToTime and BeginLogID/EndLogID.
   Please also share `GetFirmwareVersion` and `FirmwareUpgradeHttp`.
2. ~~Logs during outages~~: answered on hardware (the device re-sends in order). Remaining: how many unsent logs
   can it hold? **Logs during outages.** If the server does not acknowledge a `TimeLog_v2`, does the device keep it and
   re-send it later? How long, and in what order? Is `TransID` unique per log or per attempt?
3. ~~Time zone~~: answered (local time plus `UtcTimezoneMinutes`). Remaining: is there a set-time command? **Time zone.** Is `<Time>` (e.g. `2013-05-06-T11:09:30Z`) UTC or the device's local time?
   Does the device set its clock from `<ServerTime>` in the KeepAlive reply? Is there a set-time command?
4. ~~TLS~~: answered, `wss://` works. **TLS.** Does P205 firmware support `wss://`? Which TLS versions, and does it check certificates (e.g. Let's Encrypt)?
5. **Authentication.** The demo notes that the P205 sends its serial number as `CloudId` and may send the
   comm password or serial as the Login token. What does it send exactly, and can firmware send the comm password instead?
6. **Undocumented commands** used in the demo simulator: `EnrollFaceByPhoto` (face enrollment from a photo?),
   `EmptyAllData` and `GetFirmwareVersion`. Please share their formats.
7. **Face punches.** Which `<Action>` value is sent for face verification? The spec's list has no face entry.
8. **Names.** Maximum name length on the device. Can the P205 display Bangla?
9. **Door and other commands.** Is there a remote door-open, a reboot, or a way to clear logs over WebSocket?
