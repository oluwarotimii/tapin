"use client"

import { useState, useEffect } from "react"
import { reader, type TapEvent } from "../reader"
import { useReaderStatus, useFingerprintBridgeConnected } from "../hooks"
import { tapTag, hexA } from "../tapFormat"

const STATUS_META: Record<string, { label: string; color: string }> = {
  disconnected: { label: "offline", color: "#ff4d6a" },
  connecting: { label: "connecting", color: "#ffb03a" },
  connected: { label: "online", color: "#00e5a0" },
  error: { label: "error", color: "#ff4d6a" },
}

interface AdmsDevice {
  serial: string
  name: string
  enabled: boolean
  lastSeenAt: string | null
  createdAt: string
  lastStamp: number
  _count: { punches: number }
}

interface AdmsPunch {
  id: string
  pin: string
  punchedAt: string
  result: string | null
  cloudSyncedAt: string | null
  cloudSyncError: string | null
  device: { serial: string; name: string }
}

interface CloudSyncStatus {
  enabled: boolean
  pending: number
  lastError: string | null
  lastErrorAt: string | null
}

interface AdmsStatus {
  devices: AdmsDevice[]
  punches: AdmsPunch[]
  cloudSync: CloudSyncStatus
}

export default function Devices() {
  const status = useReaderStatus()
  const fingerprintConnected = useFingerprintBridgeConnected()
  const [feed, setFeed] = useState<TapEvent[]>([])
  const [adms, setAdms] = useState<AdmsStatus | null>(null)
  const [admsError, setAdmsError] = useState<string | null>(null)

  useEffect(() => {
    return reader.subscribeTaps((ev) => {
      setFeed((prev) => [ev, ...prev].slice(0, 30))
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    async function pollAdms() {
      try {
        const res = await fetch("/api/v1/devices", { cache: "no-store" })
        if (!res.ok) throw new Error(`status ${res.status}`)
        const data = (await res.json()) as AdmsStatus
        if (!cancelled) {
          setAdms(data)
          setAdmsError(null)
        }
      } catch (error) {
        if (!cancelled) {
          setAdmsError(
            error instanceof Error
              ? error.message
              : "Unable to read ADMS status",
          )
        }
      }
    }
    pollAdms()
    const timer = setInterval(pollAdms, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function poll() {
      try {
        const res = await fetch("/api/v1/taps/recent")
        if (!res.ok) return
        const j = await res.json()
        if (!cancelled && Array.isArray(j.taps) && j.taps.length) {
          setFeed((prev) => {
            const seen = new Set<string>()
            const merged = [...j.taps, ...prev]
            return merged
              .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
              .slice(0, 30)
          })
        }
      } catch {
        /* ignore */
      }
    }
    poll()
    const t = setInterval(poll, 3000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [])

  const meta = STATUS_META[status] ?? STATUS_META.disconnected
  const admsRecent = adms?.devices.some((device) => {
    if (!device.enabled || !device.lastSeenAt) return false
    return Date.now() - new Date(device.lastSeenAt).getTime() < 3 * 60_000
  })
  const admsBadgeColor = admsError
    ? "#ff4d6a"
    : admsRecent
      ? "#00e5a0"
      : "#ffb03a"
  const admsBadgeLabel = admsError
    ? "status unavailable"
    : !adms
      ? "loading status"
      : adms.devices.length === 0
        ? "waiting for UA300"
        : admsRecent
          ? "device recently seen"
          : "device not recently seen"

  return (
    <div className="p-6 max-w-3xl">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-lg font-semibold" style={{ color: "#dde2ec" }}>
          Devices
        </h1>
        <p className="text-xs font-mono mt-0.5" style={{ color: "#56627a" }}>
          RFID, fingerprint bridge & UA300 ADMS
        </p>
      </div>

      {/* UA300 ADMS receiver and local-to-cloud relay */}
      <div
        className="rounded-xl p-5 mb-4"
        style={{ background: "#111418", border: "1px solid #1e2530" }}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-sm font-semibold" style={{ color: "#dde2ec" }}>
              UA300 · ADMS
            </div>
            <div
              className="text-xs font-mono mt-1"
              style={{ color: "#56627a" }}
            >
              Ethernet attendance receiver · refreshes every 5 seconds
            </div>
          </div>
          <span
            className="text-xs font-mono px-2.5 py-1 rounded-full"
            style={{
              background: hexA(admsBadgeColor, 0.1),
              color: admsBadgeColor,
              border: `1px solid ${hexA(admsBadgeColor, 0.25)}`,
            }}
          >
            {admsBadgeLabel}
          </span>
        </div>

        {admsError ? (
          <p className="mt-4 text-xs font-mono" style={{ color: "#ff4d6a" }}>
            Could not load receiver status ({admsError}). Sign in as an admin
            and refresh this page.
          </p>
        ) : !adms ? (
          <p className="mt-4 text-xs font-mono" style={{ color: "#56627a" }}>
            Loading device status…
          </p>
        ) : (
          <>
            {adms.devices.length === 0 ? (
              <p
                className="mt-4 text-xs font-mono"
                style={{ color: "#ffb03a" }}
              >
                No UA300 has contacted this TapIn receiver yet. Check the
                terminal’s ADMS address and network path.
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {adms.devices.map((device) => {
                  const lastSeen = device.lastSeenAt
                    ? new Date(device.lastSeenAt)
                    : null
                  const online =
                    !!lastSeen && Date.now() - lastSeen.getTime() < 3 * 60_000
                  const color = !device.enabled
                    ? "#ff4d6a"
                    : online
                      ? "#00e5a0"
                      : "#ffb03a"
                  return (
                    <div
                      key={device.serial}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                      style={{
                        background: "#0d1015",
                        border: "1px solid #1e2530",
                      }}
                    >
                      <div>
                        <div
                          className="text-xs font-mono"
                          style={{ color: "#dde2ec" }}
                        >
                          {device.name} · {device.serial}
                        </div>
                        <div
                          className="text-xs font-mono mt-1"
                          style={{ color: "#56627a" }}
                        >
                          {device._count.punches} punches · last seen{" "}
                          {lastSeen?.toLocaleString() ?? "not yet"}
                        </div>
                      </div>
                      <span className="text-xs font-mono" style={{ color }}>
                        {!device.enabled
                          ? "disabled"
                          : online
                            ? "recently connected"
                            : "stale / awaiting heartbeat"}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}

            <div
              className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3"
              style={{ borderColor: "#1e2530" }}
            >
              <span className="text-xs font-mono" style={{ color: "#56627a" }}>
                Cloud relay:{" "}
                {adms.cloudSync.enabled ? "enabled" : "not configured"}
                {adms.cloudSync.enabled
                  ? ` · ${adms.cloudSync.pending} pending`
                  : ""}
              </span>
              {adms.cloudSync.lastError && (
                <span
                  className="text-xs font-mono"
                  style={{ color: "#ff4d6a" }}
                >
                  Latest sync error: {adms.cloudSync.lastError}
                </span>
              )}
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr style={{ borderBottom: "1px solid #1e2530" }}>
                    {["Punch time", "Device", "PIN", "Result", "Cloud"].map(
                      (label) => (
                        <th
                          key={label}
                          className="text-left px-2 py-2 font-mono"
                          style={{ color: "#2e3a4e" }}
                        >
                          {label}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {adms.punches.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="text-center py-5 font-mono"
                        style={{ color: "#2e3540" }}
                      >
                        no UA300 punches received yet
                      </td>
                    </tr>
                  ) : (
                    adms.punches.map((punch) => (
                      <tr
                        key={punch.id}
                        style={{ borderBottom: "1px solid #161b22" }}
                      >
                        <td
                          className="px-2 py-2 font-mono"
                          style={{ color: "#56627a" }}
                        >
                          {new Date(punch.punchedAt).toLocaleString()}
                        </td>
                        <td
                          className="px-2 py-2 font-mono"
                          style={{ color: "#56627a" }}
                        >
                          {punch.device.serial}
                        </td>
                        <td
                          className="px-2 py-2 font-mono"
                          style={{ color: "#00e5a0" }}
                        >
                          {punch.pin}
                        </td>
                        <td
                          className="px-2 py-2 font-mono"
                          style={{ color: "#dde2ec" }}
                        >
                          {punch.result ?? "processing"}
                        </td>
                        <td
                          className="px-2 py-2 font-mono"
                          style={{
                            color: punch.cloudSyncedAt
                              ? "#00e5a0"
                              : adms.cloudSync.enabled
                                ? "#ffb03a"
                                : "#56627a",
                          }}
                        >
                          {punch.cloudSyncedAt
                            ? "synced"
                            : adms.cloudSync.enabled
                              ? "queued"
                              : "local"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Reader panel */}
      <div
        className="rounded-xl p-5 mb-4"
        style={{ background: "#111418", border: "1px solid #1e2530" }}
      >
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center"
              style={{
                background: hexA(meta.color, 0.1),
                border: `1px solid ${hexA(meta.color, 0.25)}`,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <path
                  d="M2.5 7a7 7 0 0 1 13 0"
                  stroke={meta.color}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path
                  d="M5 9.5a4.5 4.5 0 0 1 8 0"
                  stroke={meta.color}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle cx="9" cy="12" r="1.2" fill={meta.color} />
              </svg>
            </div>
            <div>
              <div
                className="text-sm font-semibold"
                style={{ color: "#dde2ec" }}
              >
                RFID Reader
              </div>
              <div className="text-xs font-mono" style={{ color: "#56627a" }}>
                USB HID keyboard-wedge · reads card UID as keystrokes
              </div>
            </div>
          </div>
          <span
            className="text-xs font-mono px-2.5 py-1 rounded-full capitalize"
            style={{
              background: hexA(meta.color, 0.1),
              color: meta.color,
              border: `1px solid ${hexA(meta.color, 0.25)}`,
            }}
          >
            {meta.label}
          </span>
        </div>

        <div className="mt-4 flex items-center gap-2">
          {status === "connected" ? (
            <button
              onClick={() => reader.disconnect()}
              className="text-xs font-mono px-3 py-1.5 rounded transition-all"
              style={{
                color: "#ff4d6a",
                border: "1px solid rgba(255,77,106,0.3)",
              }}
              onMouseEnter={(e) =>
                (e.currentTarget.style.background = "rgba(255,77,106,0.08)")
              }
              onMouseLeave={(e) =>
                (e.currentTarget.style.background = "transparent")
              }
            >
              Disconnect
            </button>
          ) : (
            <button
              onClick={() => reader.connect()}
              className="text-xs font-mono px-3 py-1.5 rounded transition-all"
              style={{ background: "#00e5a0", color: "#0a0c0f" }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "#00ffb3"
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "#00e5a0"
              }}
            >
              Connect
            </button>
          )}
          <span className="text-xs font-mono" style={{ color: "#2e3540" }}>
            arms/disarms the kiosk's card input — no separate service needed
          </span>
        </div>
      </div>

      {/* Fingerprint bridge panel */}
      <div
        className="rounded-xl p-5 mb-4"
        style={{ background: "#111418", border: "1px solid #1e2530" }}
      >
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center"
              style={{
                background: hexA(
                  fingerprintConnected ? "#00e5a0" : "#ff4d6a",
                  0.1,
                ),
                border: `1px solid ${hexA(
                  fingerprintConnected ? "#00e5a0" : "#ff4d6a",
                  0.25,
                )}`,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <path
                  d="M9 2.5a6 6 0 0 1 6 6v1.5"
                  stroke={fingerprintConnected ? "#00e5a0" : "#ff4d6a"}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path
                  d="M9 6.5a2 2 0 0 1 2 2v3a4 4 0 0 1-4 4"
                  stroke={fingerprintConnected ? "#00e5a0" : "#ff4d6a"}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path
                  d="M3 9a6 6 0 0 1 2.5-4.9"
                  stroke={fingerprintConnected ? "#00e5a0" : "#ff4d6a"}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </div>
            <div>
              <div
                className="text-sm font-semibold"
                style={{ color: "#dde2ec" }}
              >
                Fingerprint Bridge
              </div>
              <div className="text-xs font-mono" style={{ color: "#56627a" }}>
                local companion service · see docs/fingerprint-integration.md
              </div>
            </div>
          </div>
          <span
            className="text-xs font-mono px-2.5 py-1 rounded-full capitalize"
            style={{
              background: hexA(
                fingerprintConnected ? "#00e5a0" : "#ff4d6a",
                0.1,
              ),
              color: fingerprintConnected ? "#00e5a0" : "#ff4d6a",
              border: `1px solid ${hexA(
                fingerprintConnected ? "#00e5a0" : "#ff4d6a",
                0.25,
              )}`,
            }}
          >
            {fingerprintConnected ? "online" : "not connected"}
          </span>
        </div>
      </div>

      {/* Live tap feed */}
      <div
        className="rounded-xl overflow-hidden"
        style={{ border: "1px solid #1e2530" }}
      >
        <div
          className="px-4 py-2.5 flex items-center justify-between"
          style={{ background: "#111418", borderBottom: "1px solid #1e2530" }}
        >
          <span
            className="text-xs font-mono uppercase tracking-widest"
            style={{ color: "#56627a" }}
          >
            Live tap feed
          </span>
          <span className="text-xs font-mono" style={{ color: "#2e3a4e" }}>
            {feed.length} in session
          </span>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr style={{ borderBottom: "1px solid #1e2530" }}>
              <th
                className="text-left px-4 py-2 text-xs font-mono"
                style={{ color: "#2e3a4e" }}
              >
                Time
              </th>
              <th
                className="text-left px-4 py-2 text-xs font-mono"
                style={{ color: "#2e3a4e" }}
              >
                Card
              </th>
              <th
                className="text-left px-4 py-2 text-xs font-mono"
                style={{ color: "#2e3a4e" }}
              >
                Decision
              </th>
              <th
                className="text-left px-4 py-2 text-xs font-mono"
                style={{ color: "#2e3a4e" }}
              >
                Student
              </th>
            </tr>
          </thead>
          <tbody>
            {feed.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="text-center py-8 text-xs font-mono"
                  style={{ color: "#2e3540" }}
                >
                  no taps received yet
                </td>
              </tr>
            ) : (
              feed.map((ev, i) => {
                const t = tapTag(ev.result)
                return (
                  <tr
                    key={ev.id}
                    style={{
                      borderBottom:
                        i < feed.length - 1 ? "1px solid #161b22" : "none",
                      background: "#0d1015",
                    }}
                  >
                    <td
                      className="px-4 py-2.5 text-xs font-mono"
                      style={{ color: "#56627a" }}
                    >
                      {ev.time}
                    </td>
                    <td
                      className="px-4 py-2.5 text-xs font-mono"
                      style={{ color: "#00e5a0" }}
                    >
                      {ev.cardId}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className="text-xs font-mono px-1.5 py-0.5 rounded"
                        style={{
                          background: hexA(t.color, 0.1),
                          color: t.color,
                          border: `1px solid ${hexA(t.color, 0.2)}`,
                        }}
                      >
                        {t.label}
                      </span>
                    </td>
                    <td
                      className="px-4 py-2.5 text-xs"
                      style={{ color: "#dde2ec" }}
                    >
                      {t.name}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
