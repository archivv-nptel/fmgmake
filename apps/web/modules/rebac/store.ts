import "server-only";
import { prisma } from "@formbricks/database";
import type { RebacCheckpointModel } from "@formbricks/database/prisma";
import {
  FmgmakeCoreF01StateSchema,
  OpenMlsRoomMetadataSchema,
  validateOpenMlsNoDowngrade,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import {
  type F01StateStore,
  IdempotencyConflictError,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

const decode = (row: RebacCheckpointModel) =>
  FmgmakeCoreF01StateSchema.parse({
    id: row.id,
    tenant_id: row.tenantId,
    idempotency_key: row.idempotencyKey,
    status: row.status,
    payload_json: row.payloadJson,
    audit_checksum: row.auditChecksum,
  });

export const checkpointStore: F01StateStore = {
  async getByTenantAndIdempotencyKey(tenantId, idempotencyKey) {
    const row = await prisma.rebacCheckpoint.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
    return row && decode(row);
  },
  async getById(id, tenantId) {
    const row = await prisma.rebacCheckpoint.findUnique({ where: { id, tenantId } });
    return row && decode(row);
  },
  async listByTenant(tenantId, limit = 100) {
    const rows = await prisma.rebacCheckpoint.findMany({
      where: { tenantId },
      take: limit,
      orderBy: { id: "asc" },
    });
    return rows.map(decode);
  },
  async upsert(record, previousChecksum) {
    const identity = { id: record.id, tenantId: record.tenant_id, idempotencyKey: record.idempotency_key };
    const data = {
      status: record.status,
      payloadJson: record.payload_json,
      auditChecksum: record.audit_checksum,
    };
    // Exactly one worker may enter PENDING. Never overwrite a checkpoint after losing ownership.
    const result =
      previousChecksum === undefined
        ? await prisma.rebacCheckpoint.createMany({ data: [{ ...identity, ...data }], skipDuplicates: true })
        : await prisma.rebacCheckpoint.updateMany({
            where: { ...identity, auditChecksum: previousChecksum },
            data,
          });
    if (result.count !== 1) throw new IdempotencyConflictError("Concurrent request for this idempotency key");
    return record;
  },
  async advanceRoom(room) {
    const { tenantId, roomId } = room;
    const key = { tenantId, roomId };
    const metadata = JSON.stringify(room);
    // Hold the row lock only for the metadata comparison, never across a provider call.
    await prisma.$transaction(async (tx) => {
      await tx.rebacRoom.createMany({ data: [{ ...key, metadata }], skipDuplicates: true });
      const [current] = await tx.$queryRaw<
        Array<{ metadata: string }>
      >`SELECT metadata FROM "RebacRoom" WHERE tenant_id = ${tenantId} AND room_id = ${roomId} FOR UPDATE`;
      validateOpenMlsNoDowngrade(room, OpenMlsRoomMetadataSchema.parse(JSON.parse(current.metadata)));
      await tx.rebacRoom.update({ where: { tenantId_roomId: key }, data: { metadata } });
    });
  },
};
