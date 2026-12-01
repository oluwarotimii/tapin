export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { startCloudPunchSyncWorker } = await import("./server/cloudPunchSync")
  startCloudPunchSyncWorker()
}
