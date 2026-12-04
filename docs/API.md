# Connecting other software: REST API, webhooks and MCP

OpenTipsoi can talk to ERPs, accounting software, CRMs, automation tools and AI assistants.
There are three ways in, and they share one set of API keys and permissions:

| | Use it when | Address |
|---|---|---|
| **REST API** | Another program reads or changes data when *it* wants: nightly sync, reports, adding employees from your ERP. | `https://<your-server>/api/v1` |
| **Webhooks** | Another program must know *the moment* something happens: a punch, new leave, a final payroll month. | You give OpenTipsoi an address to call. |
| **MCP** | An AI assistant (Claude, Cursor, and others that support MCP) answers questions and helps with tasks. | `https://<your-server>/mcp` |

A machine-readable description of the API is always at `/api/v1/openapi.json` (OpenAPI 3.1).
Import it into Postman, Insomnia or a code generator.

> **HTTPS first.** API keys travel in every request. Outside the office network, put OpenTipsoi
> behind HTTPS before connecting anything: see [GOING-ONLINE.md](GOING-ONLINE.md).

## API keys

Owners and admins make keys in **Integrations** (left menu). Give each program its own key
with only the permissions it needs. The key is shown once; OpenTipsoi stores only a hash of it.
Revoking a key stops it at once, along with any webhooks it added.

Send the key in every request:

```bash
curl -H "Authorization: Bearer otk_…" https://hr.example.com/api/v1
```

`GET /api/v1` tells you the company, its time zone, today's date there, and the key's permissions.

| Permission | Allows |
|---|---|
| `employees:read` | Read employees, branches, departments and designations. |
| `employees:write` | Add and change employees. |
| `attendance:read` | Read punches, daily attendance and monthly summaries. |
| `attendance:write` | Add missed punches. They wait for an owner or admin to approve them. |
| `leave:read` | Read leave types, requests and balances. |
| `leave:write` | Ask for leave, and approve, reject or cancel it. |
| `payroll:read` | Read payroll months and payslips, and employees' bank and wallet details. |
| `devices:read` | Read devices and whether they are online. |
| `webhooks:manage` | Let the program add and remove its own webhooks (Zapier, n8n, Make). |

Changes made with a key are recorded in the activity log as **API key: \<name\>**.

The `ADMIN_API_TOKEN` from the server's `.env` also works, with every permission. Use it only
for your own scripts; give other programs their own keys.

## Conventions

- **JSON in, JSON out.** Field names are `snake_case`.
- **Dates and times.** Dates such as `2026-12-01` are the company's local dates (usually
  Asia/Dhaka). Times are ISO 8601 in UTC, such as `2026-12-01T03:02:11.000Z`.
- **Ids.** Every employee has an `id` (OpenTipsoi's number) and a `code` (your employee
  number). Use `code` to match records with an ERP, for example
  `GET /api/v1/employees/by-code/EMP-0101`.
- **Paging.** Lists answer `{ "data": [...], "next_cursor": "…" }`, oldest first. Pass
  `next_cursor` back as `cursor` for the next page; `null` means there is no more.
  `limit` is 1-500 (default 100).
- **Errors** answer `{ "error": "A sentence for people", "code": "machine_code" }` with the
  usual status: 400 invalid input, 401 no or bad key, 403 missing permission, 404 not found,
  409 conflict (for example a duplicate employee number), 429 too many requests.
- **Rate limit.** 600 requests a minute per key. Every answer has `X-RateLimit-Limit`,
  `X-RateLimit-Remaining` and `X-RateLimit-Reset`; a 429 also has `Retry-After`.

## Endpoints

Each endpoint is also an MCP tool with the same name, inputs and permission, except the
ones marked —. Full input details are in `/api/v1/openapi.json`.

**General**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1` | any key | `get_api_info` | About this OpenTipsoi. |

**Employees**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/employees` | `employees:read` | `list_employees` | List or search employees. |
| `GET /api/v1/employees/{id}` | `employees:read` | `get_employee` | Get one employee. |
| `GET /api/v1/employees/by-code/{code}` | `employees:read` | `get_employee_by_code` | Get an employee by employee number. |
| `POST /api/v1/employees` | `employees:write` | `create_employee` | Add an employee. |
| `PATCH /api/v1/employees/{id}` | `employees:write` | `update_employee` | Change an employee. |
| `PUT /api/v1/employees/by-code/{code}` | `employees:write` | — | Add or change an employee by employee number. |
| `GET /api/v1/org` | `employees:read` | `list_org_units` | List branches, departments and designations. |

**Attendance**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/attendance/today` | `attendance:read` | `get_today_overview` | Today at a glance. |
| `GET /api/v1/attendance/daily` | `attendance:read` | `get_daily_attendance` | Daily attendance. |
| `GET /api/v1/attendance/monthly` | `attendance:read` | `get_monthly_attendance` | Monthly attendance summary. |
| `GET /api/v1/punches` | `attendance:read` | `list_punches` | List punches. |
| `POST /api/v1/attendance/corrections` | `attendance:write` | `add_missed_punch` | Add a missed punch. |

**Leave**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/leave/types` | `leave:read` | `list_leave_types` | List leave types. |
| `GET /api/v1/leave/requests` | `leave:read` | `list_leave_requests` | List leave requests. |
| `GET /api/v1/leave/balances` | `leave:read` | `get_leave_balances` | Leave balances. |
| `POST /api/v1/leave/requests` | `leave:write` | `request_leave` | Ask for leave. |
| `POST /api/v1/leave/check` | `leave:read` | `check_leave_request` | Check a leave request before asking. |
| `POST /api/v1/leave/requests/{id}/decision` | `leave:write` | `decide_leave` | Approve, reject or cancel leave. |

**Payroll**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/payroll/runs` | `payroll:read` | `list_payroll_months` | List payroll months. |
| `GET /api/v1/payroll/runs/{month}/payslips` | `payroll:read` | `get_payslips` | Payslips for a month. |

**Devices**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/devices` | `devices:read` | `list_devices` | List devices. |

**Events**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/events` | any key | `list_events` | Recent events. |

**Webhooks**

| Method and path | Permission | MCP tool | What it does |
|---|---|---|---|
| `GET /api/v1/webhooks` | `webhooks:manage` | — | List this key's webhooks. |
| `POST /api/v1/webhooks` | `webhooks:manage` | — | Add a webhook. |
| `DELETE /api/v1/webhooks/{id}` | `webhooks:manage` | — | Remove a webhook. |


### Examples

Copy new punches into another system, without missing or repeating any. Keep the last
`next_cursor` you received and send it next time:

```bash
curl -H "Authorization: Bearer $KEY" "https://hr.example.com/api/v1/punches?cursor=18250&limit=500"
```

Who was late yesterday:

```bash
curl -H "Authorization: Bearer $KEY" "https://hr.example.com/api/v1/attendance/daily?date=2026-12-03" \
  | jq '.data[] | select(.late) | {name: .employee.name, in, late_minutes}'
```

Add or update an employee from your ERP. It is safe to repeat:

```bash
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  https://hr.example.com/api/v1/employees/by-code/EMP-0101 \
  -d '{"name": "Nasima Akter", "name_bn": "নাসিমা আক্তার", "device_user_id": "101",
       "department": "Accounts", "joined_on": "2026-01-15", "phone": "01711000000"}'
```

Branch, department and designation can be given by name (they must already exist) or by
`branch_id`, `department_id` and `designation_id`. To record that someone left, send
`"status": "left", "left_on": "2026-12-31"`. Adding an employee does not put them on devices;
do that from their page in OpenTipsoi.

Record leave that was approved in your ERP:

```bash
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  https://hr.example.com/api/v1/leave/requests \
  -d '{"employee_id": 12, "leave_type_id": 1, "from": "2026-12-20", "to": "2026-12-21", "approved": true}'
```

The balance is checked first. If it is not enough, the answer is 400 with the reason.

## Webhooks

Add a webhook in **Integrations → New webhook**: a name, the address to call, and the events
to send. OpenTipsoi then sends a `POST` with a JSON body for each event:

```json
{
  "id": "evt_1042",
  "type": "punch.created",
  "timestamp": "2026-12-04T03:02:11.512Z",
  "data": {
    "id": 18251,
    "punched_at": "2026-12-04T03:02:09.000Z",
    "device_user_id": "101",
    "employee": { "id": 12, "code": "EMP-0101", "name": "Nasima Akter" },
    "device": { "serial": "P20500042", "name": "Front door" },
    "verify_mode": "FACE",
    "attend_status": "duty_on",
    "has_photo": false,
    "received_at": "2026-12-04T03:02:11.498Z"
  }
}
```

`data` has the same shape as the matching API answer: a punch is a punch from
`/api/v1/punches`, a leave event carries the leave request, and so on.

| Event | Needs | When |
|---|---|---|
| `punch.created` | `attendance:read` | Someone punched on a device (face, finger, card or PIN). |
| `employee.created` | `employees:read` | An employee was added. |
| `employee.updated` | `employees:read` | An employee's details changed, including when they leave. |
| `leave.requested` | `leave:read` | Leave was asked for and waits for a decision. |
| `leave.approved` | `leave:read` | Leave was approved (or added already approved). |
| `leave.rejected` | `leave:read` | Leave was rejected by the line manager or HR. |
| `leave.cancelled` | `leave:read` | Leave was cancelled or withdrawn. |
| `correction.created` | `attendance:read` | A missed punch was added by hand (it may still need approval). |
| `correction.decided` | `attendance:read` | A hand-added punch was approved or rejected. |
| `payroll.finalized` | `payroll:read` | A month's payroll was made final; payslips are ready. |
| `payroll.reopened` | `payroll:read` | A final month was reopened for changes. |
| `device.online` | `devices:read` | A device connected. |
| `device.offline` | `devices:read` | A device lost its connection. |
| `device.discovered` | `devices:read` | A new device asked to connect and waits for approval. |


**Delivery.** Answer with any 2xx status within 15 seconds. Anything else, including a
redirect, counts as a failure. OpenTipsoi then tries again after 5 seconds, 5 minutes, 30
minutes, 2, 5, 10, 14 and 20 hours, and 24 hours (about three days in all). A webhook that
accepts nothing in that time is turned off, and the owner can turn it on again. Each
webhook's **Deliveries** list shows every attempt, the answer and any error, with
**Send again**. Events can arrive more than once and out of order: use `id` to ignore repeats.

**Where webhooks may point.** Any `https://` or `http://` address, including machines on the
office network (an ERP at `192.168.0.10`, for example). Addresses on the OpenTipsoi server itself
(`localhost`, `127.0.0.1`) and link-local addresses are refused.

### Checking the signature

Each request is signed the [Standard Webhooks](https://www.standardwebhooks.com/) way, so
their libraries (`npm i standardwebhooks`, `pip install standardwebhooks`, and others) can
check it directly with the webhook's signing secret (`whsec_…`). The headers are:

| Header | Value |
|---|---|
| `webhook-id` | The event id, the same as `id` in the body. |
| `webhook-timestamp` | When this attempt was sent, in Unix seconds. |
| `webhook-signature` | `v1,` followed by the base64 HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{raw body}`, keyed with the base64-decoded part of the secret after `whsec_`. |

Check the raw body exactly as it arrived, before any JSON parsing. Refuse timestamps more
than five minutes away from your clock.

Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret, headers, rawBody) {
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = Buffer.from(createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64"));
  return headers["webhook-signature"].split(" ").some((s) => {
    const [version, sig] = s.split(",");
    const given = Buffer.from(sig ?? "");
    return version === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

Python:

```python
import base64, hashlib, hmac, time

def verify(secret: str, headers, raw_body: bytes) -> bool:
    msg_id, ts = headers["webhook-id"], headers["webhook-timestamp"]
    if abs(time.time() - int(ts)) > 300:
        return False
    key = base64.b64decode(secret.removeprefix("whsec_"))
    digest = hmac.new(key, f"{msg_id}.{ts}.".encode() + raw_body, hashlib.sha256).digest()
    expected = base64.b64encode(digest).decode()
    return any(hmac.compare_digest(s[3:], expected)
               for s in headers["webhook-signature"].split() if s.startswith("v1,"))
```

PHP:

```php
function verify(string $secret, array $h, string $rawBody): bool {
    if (abs(time() - (int)$h['webhook-timestamp']) > 300) return false;
    $key = base64_decode(substr($secret, 6));
    $expected = base64_encode(hash_hmac('sha256', "{$h['webhook-id']}.{$h['webhook-timestamp']}.$rawBody", $key, true));
    foreach (explode(' ', $h['webhook-signature']) as $s) {
        if (str_starts_with($s, 'v1,') && hash_equals($expected, substr($s, 3))) return true;
    }
    return false;
}
```

### Polling instead of webhooks

When OpenTipsoi cannot reach the other program (for example, OpenTipsoi is in the office
and the ERP is in the cloud), the other program can ask for the same events instead:

```bash
curl -H "Authorization: Bearer $KEY" "https://hr.example.com/api/v1/events?types=punch.created,leave.approved&cursor=1041"
```

Events are kept for 30 days. They are recorded once at least one API key or webhook exists.
A key sees only the events its permissions allow.

### Webhooks added by programs (Zapier, n8n, Make)

Tools that set up their own webhooks can use a key with `webhooks:manage`:
`POST /api/v1/webhooks` with `{"url": "...", "events": ["punch.created"]}` answers with the
signing secret, and `DELETE /api/v1/webhooks/{id}` removes it. A program can only see and
remove the webhooks it added, and only for events its key may read.

## Recipes

### ERPNext / Frappe HR

ERPNext records biometric punches as **Employee Checkin**. In ERPNext, put each person's
OpenTipsoi device ID in the Employee's **Attendance Device ID (Biometric/RF tag ID)** field,
and make an API key and secret for a user that may create check-ins.

Then either:

- **Webhook, through n8n or Make:** trigger on `punch.created`, then `POST` to
  `https://erp.example.com/api/method/hrms.hr.doctype.employee_checkin.employee_checkin.add_log_based_on_employee_field`
  with the header `Authorization: token <api_key>:<api_secret>` and the form fields
  `employee_field_value` = `data.device_user_id`, `timestamp` = `data.punched_at` in your
  ERP's time zone as `YYYY-MM-DD HH:MM:SS`, `device_id` = `data.device.serial`, and
  `log_type` = `IN` for `duty_on`, `OUT` for `duty_off`, empty otherwise.
- **A small script run every few minutes,** which also catches up after downtime:

```python
import json, pathlib, requests
from datetime import datetime
from zoneinfo import ZoneInfo

OT, OT_KEY = "https://hr.example.com", "otk_…"
ERP, ERP_AUTH = "https://erp.example.com", "token api_key:api_secret"
STATE = pathlib.Path("last_punch.txt")
LOG_TYPE = {"duty_on": "IN", "duty_off": "OUT"}

cursor = STATE.read_text().strip() if STATE.exists() else None
while True:
    page = requests.get(f"{OT}/api/v1/punches", params={"limit": 500, **({"cursor": cursor} if cursor else {})},
                        headers={"Authorization": f"Bearer {OT_KEY}"}, timeout=30).json()
    for p in page["data"]:
        if not p["punched_at"]:
            continue
        local = datetime.fromisoformat(p["punched_at"].replace("Z", "+00:00")).astimezone(ZoneInfo("Asia/Dhaka"))
        r = requests.post(f"{ERP}/api/method/hrms.hr.doctype.employee_checkin.employee_checkin.add_log_based_on_employee_field",
                          headers={"Authorization": ERP_AUTH},
                          data={"employee_field_value": p["device_user_id"], "timestamp": local.strftime("%Y-%m-%d %H:%M:%S"),
                                "device_id": p["device"]["serial"], "log_type": LOG_TYPE.get(p["attend_status"], "")}, timeout=30)
        if not r.ok and "No Employee found" not in r.text:
            raise SystemExit(f"ERPNext refused punch {p['id']}: {r.text[:200]}")
        STATE.write_text(str(p["id"]))
    if not page["next_cursor"]:
        break
    cursor = page["next_cursor"]
```

### Odoo

Odoo keeps one `hr.attendance` record per stay, with `check_in` and `check_out`. The easiest
source is daily attendance: each night, read `GET /api/v1/attendance/daily?date=<yesterday>`
and create one record per person with `check_in` = `in` and `check_out` = `out`. Odoo wants
naive UTC strings such as `2026-12-03 03:02:11`. Match people by putting the OpenTipsoi
employee number in the Odoo employee's **Badge ID** (`barcode`).

### Zoho People

Zoho People's attendance API (`POST /people/api/attendance`) accepts `mapId`, the ID a person
has on the biometric device. Send `data.device_user_id` as `mapId` and the punch time as
`checkIn` for `duty_on` or `checkOut` for `duty_off`.

### Accounting and bank transfers

`GET /api/v1/payroll/runs/2026-11/payslips` gives every payslip of a month with each earning
and deduction line, net pay and the payment method (bank account or mobile wallet). Wait for
the `payroll.finalized` event, or check that `status` is `final`, before posting it to your
books: draft months can still change.

### Spreadsheets and BI tools

Power BI, Google Sheets (Apps Script), Excel Power Query and Metabase can all read JSON from a
URL with an `Authorization` header. `/api/v1/attendance/monthly?month=2026-11` gives one line
per person, ready for a table.

## AI assistants (MCP)

OpenTipsoi is an MCP server at `https://<your-server>/mcp` (Streamable HTTP, JSON answers, no
sessions). An assistant connected with a key gets one tool for each endpoint above that the key
may use. It can then answer questions such as "Who is late today?", "How much casual leave does
Rahim have left?" or "Summarise November's overtime by department", and, with write
permissions, ask for or approve leave after you confirm.

Start with a key that has only read permissions. Add write permissions when you trust the setup.
Assistants are told to confirm with you before changing anything, and every change is in the
activity log under the key's name.

**Claude Code:**

```bash
claude mcp add --transport http opentipsoi https://hr.example.com/mcp --header "Authorization: Bearer otk_…"
```

**Cursor** (`.cursor/mcp.json`) and **VS Code** (`.vscode/mcp.json`, with `"servers"` instead of `"mcpServers"`):

```json
{
  "mcpServers": {
    "opentipsoi": {
      "type": "http",
      "url": "https://hr.example.com/mcp",
      "headers": { "Authorization": "Bearer otk_…" }
    }
  }
}
```

**Claude Desktop and other apps that only start local servers** can reach it through
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote):

```json
{
  "mcpServers": {
    "opentipsoi": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://hr.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer otk_…" }
    }
  }
}
```

Web-based connectors that require an OAuth sign-in (such as custom connectors on claude.ai or
ChatGPT) are not supported yet; use one of the clients above.

The assistant's computer must be able to reach OpenTipsoi. If it is outside the office network,
put OpenTipsoi online with HTTPS first.
