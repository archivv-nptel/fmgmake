-- Additive and safe to retry after a failed deployment. The previous release uses neither table.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "fmgmake_core_f01_state_f01" (
    "id" TEXT PRIMARY KEY,
    "tenant_id" TEXT NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "payload_json" TEXT NOT NULL,
    "audit_checksum" TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_fmgmake_core_f01_tenant_idempotency"
  ON "fmgmake_core_f01_state_f01"("tenant_id", "idempotency_key");

CREATE TABLE IF NOT EXISTS "RebacRoom" (
    "tenant_id" TEXT NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "room_id" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,
    PRIMARY KEY ("tenant_id", "room_id")
);
COMMIT;
