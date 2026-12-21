import "server-only";
import { prisma } from "@formbricks/database";
import type { FmgmakeCoreF01StateRecord } from "../../../../core/shared/contracts/own19_rebac_openmls_v1";
import { IdempotencyConflictError } from "../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

type Write = {
  record: FmgmakeCoreF01StateRecord;
  previous?: string;
  resolve: (record: FmgmakeCoreF01StateRecord) => void;
  reject: (reason: unknown) => void;
};
type Batch = Map<string, Write>;
const pending = new Map<string, Batch>();
const conflict = () => new IdempotencyConflictError("Concurrent request for this idempotency key");

// Every independent request still waits for its own conditional write to commit.
// Combining same-tenant rows avoids a transaction round trip per row under load.
async function persist(batch: Batch) {
  const writes = Array.from(batch.values());
  const { record, previous } = writes[0];
  if (writes.length === 1) {
    const identity = { id: record.id, tenantId: record.tenant_id, idempotencyKey: record.idempotency_key };
    const data = {
      status: record.status,
      payloadJson: record.payload_json,
      auditChecksum: record.audit_checksum,
    };
    const result =
      previous === undefined
        ? await prisma.rebacCheckpoint.createMany({ data: [{ ...identity, ...data }], skipDuplicates: true })
        : await prisma.rebacCheckpoint.updateMany({ where: { ...identity, auditChecksum: previous }, data });
    return result.count === 1 ? [{ id: record.id }] : [];
  }

  const rows = JSON.stringify(writes.map((w) => ({ ...w.record, previous: w.previous })));
  if (previous === undefined) {
    return prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO fmgmake_core_f01_state_f01 (id, tenant_id, idempotency_key, status, payload_json, audit_checksum)
      SELECT id, ${record.tenant_id}, idempotency_key, status, payload_json, audit_checksum
      FROM jsonb_to_recordset(${rows}::jsonb) AS changes(
        id text, idempotency_key text, status text, payload_json text, audit_checksum text
      )
      ORDER BY id
      ON CONFLICT DO NOTHING RETURNING id`;
  }
  return prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE fmgmake_core_f01_state_f01 AS target
    SET status = changes.status, payload_json = changes.payload_json, audit_checksum = changes.audit_checksum
    FROM jsonb_to_recordset(${rows}::jsonb) AS changes(
      id text, idempotency_key text, status text, payload_json text, audit_checksum text, previous text
    )
    WHERE target.tenant_id = ${record.tenant_id}
      AND target.id = changes.id AND target.idempotency_key = changes.idempotency_key
      AND target.audit_checksum = changes.previous
    RETURNING target.id`;
}

async function flush(key: string, batch: Batch) {
  if (pending.get(key) !== batch) return;
  pending.delete(key);
  try {
    const accepted = new Set((await persist(batch)).map((row) => row.id));
    for (const [id, w] of batch) {
      if (accepted.has(id)) w.resolve(w.record);
      else w.reject(conflict());
    }
  } catch (error) {
    for (const write of batch.values()) write.reject(error);
  }
}

function start(key: string) {
  const batch: Batch = new Map();
  pending.set(key, batch);
  setImmediate(() => void flush(key, batch));
  return batch;
}

// Limit each statement and avoid a second writer for the same row inside one SQL operation.
export function saveCheckpoint(record: FmgmakeCoreF01StateRecord, previous?: string) {
  const key = (previous === undefined ? "reserve:" : "advance:") + record.tenant_id;
  const batch = pending.get(key) ?? start(key);
  if (batch.has(record.id)) return Promise.reject(conflict());
  const { promise, resolve, reject } = Promise.withResolvers<FmgmakeCoreF01StateRecord>();
  batch.set(record.id, { record, previous, resolve, reject });
  if (batch.size === 32) void flush(key, batch);
  return promise;
}
