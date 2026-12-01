import { devicePunchRelay } from "@/lib/validation"
import { authFailResponse, authorizeRequest } from "@/server/guard"
import { parsePunchTime, processPunchLines } from "@/server/adms"

/**
 * Trusted edge-to-cloud import. The local receiver authenticates with a
 * taps_write API key and sends punches in device order. processPunchLines uses
 * the same unique (device, PIN, timestamp) key as direct ADMS uploads, making
 * retries safe.
 */
export async function POST(req: Request) {
  const auth = await authorizeRequest(req, ["taps_write"])
  if (!auth.ok) return authFailResponse(auth)

  const parsed = devicePunchRelay.safeParse(await req.json().catch(() => null))
  if (!parsed.success)
    return Response.json({ error: "invalid input" }, { status: 400 })

  const punches = parsed.data.punches.map((p) => ({
    ...p,
    punchedAt: parsePunchTime(p.punched_at),
  }))
  if (punches.some((punch) => !punch.punchedAt))
    return Response.json({ error: "invalid punch timestamp" }, { status: 400 })

  const result = await processPunchLines(
    parsed.data.serial,
    punches.map((p) => ({
      pin: p.pin,
      punchedAt: p.punchedAt!,
      status: p.status,
      verifyMode: p.verify_mode,
      workCode: p.work_code,
    })),
  )

  if (result.failed > 0)
    return Response.json(
      { error: "one or more punches could not be applied", result },
      { status: 503 },
    )

  return Response.json({ result })
}
