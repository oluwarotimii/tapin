import "server-only"
import { prisma } from "@/lib/db"

const BATCH_SIZE = 250
const SYNC_INTERVAL_MS = 15_000

type SyncWorkerGlobal = typeof globalThis & {
  tapinPunchSyncTimer?: NodeJS.Timeout
  tapinPunchSyncInFlight?: Promise<void>
}

function config() {
  const baseUrl = process.env.TAPIN_CLOUD_URL?.trim().replace(/\/+$/, "")
  const apiKey = process.env.TAPIN_CLOUD_API_KEY?.trim()
  if (!baseUrl || !apiKey) return null
  return { endpoint: `${baseUrl}/api/v1/device-punches`, apiKey }
}

function localWallClock(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function runSyncSafely() {
  void syncPendingDevicePunches().catch((error) => {
    console.error("TapIn cloud punch sync worker failed", error)
  })
}

/** Send locally committed punches to the cloud; failures remain in the outbox. */
export async function syncPendingDevicePunches(): Promise<void> {
  const target = config()
  if (!target) return

  const global = globalThis as SyncWorkerGlobal
  if (global.tapinPunchSyncInFlight) return global.tapinPunchSyncInFlight

  const inFlight = (async () => {
    const pending = await prisma.devicePunch.findMany({
      where: { cloudSyncedAt: null },
      orderBy: [{ punchedAt: "asc" }, { createdAt: "asc" }],
      take: BATCH_SIZE,
      include: { device: { select: { serial: true } } },
    })

    const bySerial = new Map<string, typeof pending>()
    for (const punch of pending) {
      const group = bySerial.get(punch.device.serial) ?? []
      group.push(punch)
      bySerial.set(punch.device.serial, group)
    }

    for (const [serial, punches] of bySerial) {
      const ids = punches.map((punch) => punch.id)
      try {
        const response = await fetch(target.endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${target.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            serial,
            punches: punches.map((punch) => ({
              pin: punch.pin,
              punched_at: localWallClock(punch.punchedAt),
              status: punch.status,
              verify_mode: punch.verifyMode,
              work_code: punch.workCode,
            })),
          }),
          signal: AbortSignal.timeout(8_000),
          cache: "no-store",
        })

        if (!response.ok) {
          const detail = (await response.text()).slice(0, 500)
          throw new Error(`cloud returned ${response.status}: ${detail}`)
        }

        await prisma.devicePunch.updateMany({
          where: { id: { in: ids }, cloudSyncedAt: null },
          data: {
            cloudSyncedAt: new Date(),
            cloudSyncAttempts: { increment: 1 },
            cloudSyncError: null,
          },
        })
      } catch (error) {
        await prisma.devicePunch.updateMany({
          where: { id: { in: ids }, cloudSyncedAt: null },
          data: {
            cloudSyncAttempts: { increment: 1 },
            cloudSyncError:
              error instanceof Error
                ? error.message.slice(0, 500)
                : "sync failed",
          },
        })
      }
    }
  })().finally(() => {
    global.tapinPunchSyncInFlight = undefined
  })

  global.tapinPunchSyncInFlight = inFlight
  return inFlight
}

/** Start a retry loop in the long-running local TapIn server process. */
export function startCloudPunchSyncWorker() {
  const global = globalThis as SyncWorkerGlobal
  if (global.tapinPunchSyncTimer || !config()) return

  runSyncSafely()
  global.tapinPunchSyncTimer = setInterval(() => {
    runSyncSafely()
  }, SYNC_INTERVAL_MS)
  global.tapinPunchSyncTimer.unref?.()
}

export async function getCloudPunchSyncStatus() {
  if (!config()) {
    return {
      enabled: false,
      pending: 0,
      lastError: null,
      lastErrorAt: null,
    }
  }

  const [pending, lastFailure] = await Promise.all([
    prisma.devicePunch.count({ where: { cloudSyncedAt: null } }),
    prisma.devicePunch.findFirst({
      where: { cloudSyncError: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { cloudSyncError: true, createdAt: true },
    }),
  ])

  return {
    enabled: Boolean(config()),
    pending,
    lastError: lastFailure?.cloudSyncError ?? null,
    lastErrorAt: lastFailure?.createdAt ?? null,
  }
}
