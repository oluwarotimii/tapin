ALTER TABLE "DevicePunch"
ADD COLUMN "cloudSyncedAt" TIMESTAMP(3),
ADD COLUMN "cloudSyncAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "cloudSyncError" TEXT;

CREATE INDEX "DevicePunch_cloudSyncedAt_punchedAt_idx"
ON "DevicePunch"("cloudSyncedAt", "punchedAt");
