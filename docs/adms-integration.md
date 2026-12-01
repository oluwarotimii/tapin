# ZKTeco UA300 → TapIn via ADMS (push) protocol

Status: **receiver and optional local-to-cloud relay implemented.** The
terminal keeps its own fingerprint templates and performs 1:N matching
on-device; TapIn receives attendance punches and applies the normal tap rules.

This is the hardware path for "place finger → attendance recorded" without a
browser: the UA300 identifies the student itself, then pushes the punch to us
over the network.

---

## 1. Architecture

```
UA300 (fingerprint 1:N on device)
   │  ADMS / push over the local network
   ▼
Local TapIn  /iclock/cdata  ──►  local PostgreSQL (durable first write)
                                      │
                                      └── HTTPS outbox sync ──► Cloud TapIn
   │                          │  parse ATTLOG line
   │                          │  PIN → Student.studentId
   │                          │  dedupe (device, pin, timestamp)
   │                          ▼
   │                       tapByStudentIdAt()  ── same rules as kiosk
   ▼                          │
OK: <n>  ◄─────────────────────┘  AttendanceRecord + ActiveSession
```

The device pushes; TapIn never polls it. The local TapIn receiver commits the
punch before acknowledging the device. If cloud sync is configured, a durable
outbox forwards the punch to the cloud and retries until acknowledged.
Fingerprint images/templates are **not** sent to TapIn — only `PIN + timestamp
(+ status/verify mode)`.

---

## 2. Endpoints (implemented)

ZKTeco firmware uses a fixed `/iclock/` prefix appended to the configured
Server Address.

| Method | Path                         | Purpose                             | Response                   |
| ------ | ---------------------------- | ----------------------------------- | -------------------------- |
| GET    | `/iclock/cdata`              | Handshake / options (`options=all`) | plain-text option block    |
| POST   | `/iclock/cdata?table=ATTLOG` | Attendance upload                   | `OK: <accepted>`           |
| GET    | `/iclock/getrequest`         | Command poll                        | `OK` (no pending commands) |
| POST   | `/iclock/devicecmd`          | Command result callback             | `OK`                       |
| GET    | `/iclock/ping`               | Liveness                            | `OK`                       |

All responses are `text/plain` — **not JSON**. The device only clears its
outbound queue when it receives an `OK...` body.

### ATTLOG format

One record per line, tab-separated:

```
PIN \t YYYY-MM-DD HH:mm:ss \t Status \t Verify \t WorkCode \t ...
1001 \t 2026-11-13 08:15:32 \t 0 \t 1 \t 0 \t 0 \t 0 \t 0
```

- `PIN` must equal the student's `Student.studentId` (the 4-digit school ID).
- `Status`/`Verify` are stored on `DevicePunch` for auditing; the clock-in/out
  toggle follows TapIn's own rules (`performTap`), not the device's status
  field, so behaviour matches the kiosk exactly.

---

## 3. Configure the UA300

On the terminal: **Comm → ADMS / Cloud Server Setting**

| Setting             | Value                                           |
| ------------------- | ----------------------------------------------- |
| Server Mode         | `ADMS`                                          |
| Enable Domain Name  | ON (if using a hostname)                        |
| Server Address      | your public host, e.g. `attendance.example.com` |
| Server Port         | `443` (HTTPS) or `80` (HTTP) — see §5           |
| Enable Proxy Server | OFF                                             |

> **Do not point the device at a server until the receiver is deployed and
> reachable.** A misconfigured address makes the terminal retry forever.

Exact field names vary by firmware. Send a photo of the full ADMS screen
(including anything below Server Address) if a field doesn't match.

---

## 4. Prerequisites on the device

1. **Enroll fingerprints on the UA300 itself.** TapIn does not push templates
   to the device. Use the device's own user management.
2. **User IDs must equal `Student.studentId`.** When creating a user on the
   terminal, set the ID to the student's 4-digit school ID (e.g. `1001`). If
   the IDs don't match, punches are stored but resolve to `not_recognized`.
3. **Set the terminal clock and timezone** to match the local TapIn host
   (for this deployment, `Africa/Lagos`). Punch times are parsed as wall-clock
   local time. Configure both local and cloud TapIn runtimes to use the same
   timezone for attendance dates and schedule evaluation.
4. **Enable real-time upload** if the firmware exposes it — the handshake
   already returns `Realtime=1`, which makes the device push each punch
   immediately.

---

## 5. Local receiver and cloud relay

For a LAN-first deployment, run TapIn and PostgreSQL on a computer connected
to the same router or switch as the UA300. The computer needs a stable LAN IP;
the UA300 points its ADMS address to that IP and TapIn's listening port. The
UA300 does not need internet access. The local computer needs internet access
only when it must forward queued punches to the cloud.

Configure these variables on the **local TapIn process** to enable forwarding:

```env
TAPIN_CLOUD_URL=https://tapin.femtechaccess.com.ng
TAPIN_CLOUD_API_KEY=tp_... # API key created in cloud Admin → API Keys with taps_write
```

The local process commits `DevicePunch` rows first, then a worker posts ordered
batches to `POST /api/v1/device-punches` over HTTPS. The endpoint requires a
cloud API key with the `taps_write` scope. Retries are safe: the cloud applies
the existing unique `(device, PIN, punchedAt)` key before changing attendance.
If the internet is unavailable, local attendance continues and the outbox
retries every 15 seconds. `GET /api/v1/devices` reports whether sync is
enabled, the number pending, and the latest sync error.

Apply the new `20261201150000_add_cloud_punch_sync` migration to both the local
and cloud databases before running this build. Keep student IDs in sync between
local and cloud TapIn; the device PIN is matched to `Student.studentId` at both
sites.

## 6. HTTPS / TLS note

For a local-only network, plain HTTP can be used between the terminal and the
local TapIn host if the firmware lacks HTTPS. Keep that traffic on a trusted
LAN. The local computer still forwards to cloud over HTTPS. For a terminal
connecting across the public internet, require firmware HTTPS support or a
VPN/tunnel; do not expose attendance traffic as public plain HTTP.

If your firmware supports HTTPS with a trusted CA, use it.

---

## 7. Security

The `/iclock/*` endpoints are **unauthenticated** by design — the terminal
can't send a bearer token. Protect them with:

- **Serial allowlist** (recommended): set
  `ADMS_ALLOWED_SERIALS=<serial1>,<serial2>` in the app environment. Requests
  from any other serial get `403`. Find the serial under **Device Info** on
  the terminal.
- **Network allowlist**: only allow the terminal's IP(s) to reach `/iclock/*`.
- If `ADMS_ALLOWED_SERIALS` is unset, any serial is accepted and
  auto-registered — convenient for first-time setup, not for production.

`ADMS_DEVICE_NAME` optionally sets the display name for auto-registered
devices (default: "ZKTeco device").

---

## 8. Data model

- **`Device`** — one row per terminal (`serial` unique, `lastSeenAt`,
  `lastStamp`, `enabled`).
- **`DevicePunch`** — one row per ATTLOG line. Unique on
  `(deviceId, pin, punchedAt)`; this is the idempotency guard because ADMS and
  the cloud relay may retry. `result` records the applied `TapResult.kind`;
  `cloudSyncedAt` and `cloudSyncError` show relay state.

Admin read API: `GET /api/v1/devices` (admin session) returns registered
devices and the 50 most recent punches.

---

## 9. Behaviour & limitations

- **Time-aware**: a late-delivered batch is applied against the punch
  timestamp (`tapByStudentIdAt`), not the delivery time.
- **Duplicate-safe**: re-pushed punches are ignored.
- **Same rules as the kiosk**: first punch of the day clocks in, a later punch
  clocks out (subject to `minimumMinutes`); `too_early` prevents an immediate
  accidental clock-out.
- **Backlog import**: `Stamp` starts at 0, so the first sync may replay the
  device's stored log. Those punches are applied on their original dates.
  Clear `DevicePunch` / adjust attendance if that's undesirable.
- **Timezone**: server and terminal must share a timezone; otherwise punch
  times shift by the offset.
- **No command channel yet**: `/iclock/getrequest` returns `OK` (no commands).
  Remote enrollment/sync is not implemented — enrollment stays on-device.

---

## 10. Testing the receiver locally

```bash
# handshake
curl -s "http://localhost:8443/iclock/cdata?SN=TEST123&options=all&pushver=2.2.14"
# → GET OPTION FROM: TEST123 ... Realtime=1 ...

# push one punch (PIN must exist as a student's studentId)
printf '1001\t2026-11-13 08:15:32\t0\t1\t0\t0\t0\t0\n' \
  | curl -s -X POST --data-binary @- \
    "http://localhost:8443/iclock/cdata?SN=TEST123&table=ATTLOG&Stamp=1"
# → OK: 1
```

Then check `GET /api/v1/devices` (with an admin session) or the attendance
log for the new record. Re-posting the same punch should still return `OK`
but not create a second attendance change (deduped).
