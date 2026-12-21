import { hash } from "node:crypto";
import { z } from "zod";
import {
  type FmgmakeCoreF01StateRecord,
  type FmgmakeCoreF01Status,
  OWN19_CLOUDEVENT_SPECVERSION,
  OWN19_CLOUDEVENT_TYPE,
  OWN19_CONTRACT_ID,
  OWN19_OPENMLS_CONTRACT,
  OWN19_REBAC_GRPC_CONTRACT,
  type OpenMlsRoomMetadata,
  type OpenMlsValidationResult,
  type Own19CloudEvent,
  type Own19ConsistencyMode,
  type Own19ObjectRef,
  type Ses2ErrorEnvelope,
} from "./contracts/own19_rebac_openmls_v1";

// ============================================================================
// Bounds Constants
// ============================================================================

export const MAX_DAG_NODES = 256 as const;
export const MAX_DAG_EDGES = 1024 as const;
export const MAX_DAG_DEPTH = 32 as const;
export const MAX_BATCH_UPDATES = 100 as const;

// ============================================================================
// Shared Zod v4 Primitives & Contract Schemas
// ============================================================================

export const IsoTimestampSchema = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "Invalid ISO timestamp");

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, "Expected 64-character SHA-256 hex digest");

const zName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

export const Own19ObjectRefSchema = z.strictObject({
  objectType: zName,
  objectId: z.string().min(1).max(256),
});

export const Own19SubjectRefSchema = z.strictObject({
  object: Own19ObjectRefSchema,
  optionalRelation: zName.optional(),
});

export const Own19ConsistencyModeSchema = z.enum([
  "minimize_latency",
  "at_least_as_fresh",
  "at_exact_snapshot",
  "fully_consistent",
]);

export const Own19RelationshipMutationSchema = z.strictObject({
  operation: z.enum(["touch", "delete"]),
  resource: Own19ObjectRefSchema,
  relation: zName,
  subject: Own19SubjectRefSchema,
});

export const RebacAstNodeKindSchema = z.enum(["definition", "relation", "permission", "caveat", "check"]);

export const RebacAstNodeSchema = z.strictObject({
  id: z.string().min(1).max(128),
  kind: RebacAstNodeKindSchema,
  label: z.string().min(1).max(256),
  dependsOn: z.array(z.string().min(1).max(128)).max(MAX_DAG_NODES),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const RebacPolicyDagSchema = z.strictObject({
  nodes: z.array(RebacAstNodeSchema).min(1).max(MAX_DAG_NODES),
});

export const OpenMlsSecurityModeSchema = z.enum(["e2ee_required", "e2ee_mls_ratchet"]);

export const OpenMlsRoomMetadataSchema = z.strictObject({
  roomId: z.string().min(1).max(128),
  tenantId: z.string().min(1).max(128),
  groupId: z.string().min(1).max(128),
  epoch: z.number().int().nonnegative(),
  cipherSuite: z.enum([
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
    "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  ]),
  securityMode: OpenMlsSecurityModeSchema,
  treeHashSha256: Sha256HexSchema,
  allowDowngrade: z.literal(false),
  memberCount: z.number().int().min(1),
});

export const SharedRebacOperationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("check_permission"),
    resource: Own19ObjectRefSchema,
    permission: zName,
    subject: Own19SubjectRefSchema,
    consistency: Own19ConsistencyModeSchema.optional(),
    zedToken: z.string().min(1).max(512).optional(),
    openMls: OpenMlsRoomMetadataSchema.optional(),
  }),
  z.strictObject({
    operation: z.literal("write_relationships"),
    updates: z.array(Own19RelationshipMutationSchema).min(1).max(MAX_BATCH_UPDATES),
    openMls: OpenMlsRoomMetadataSchema.optional(),
  }),
  z.strictObject({
    operation: z.literal("compile_policy_dag"),
    dag: RebacPolicyDagSchema,
  }),
  z.strictObject({
    operation: z.literal("validate_e2ee_room"),
    room: OpenMlsRoomMetadataSchema,
  }),
  z.strictObject({
    operation: z.literal("health_probe"),
  }),
]);

export const SharedRebacRequestSchema = z.strictObject({
  schemaVersion: z.literal("v1"),
  tenant_id: z.string().min(1).max(128),
  correlation_id: z.string().min(1).max(128).optional(),
  payload: SharedRebacOperationSchema,
});

export const FmgmakeCoreF01StatusSchema = z.enum([
  "PENDING",
  "VALIDATED",
  "COMPILED",
  "EXECUTING",
  "COMPLETED",
  "DEGRADED_COMPLETED",
  "FAILED",
]);

export const FmgmakeCoreF01StateSchema = z.strictObject({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: FmgmakeCoreF01StatusSchema,
  payload_json: z.string(),
  audit_checksum: Sha256HexSchema,
});

export const Own19CloudEventSchema = z.strictObject({
  specversion: z.literal(OWN19_CLOUDEVENT_SPECVERSION),
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(256),
  type: z.literal(OWN19_CLOUDEVENT_TYPE),
  datacontenttype: z.literal("application/json"),
  time: IsoTimestampSchema,
  subject: z.string().min(1).max(256),
  tenantid: z.string().min(1).max(128),
  correlationid: z.string().min(1).max(128),
  auditchecksum: Sha256HexSchema,
  data: z.record(z.string(), z.unknown()),
});

export const Ses2ErrorEnvelopeSchema = z.strictObject({
  code: z.string().min(1).max(128),
  retryable: z.boolean(),
  degraded_fallback_used: z.boolean(),
  correlation_id: z.string().min(1).max(128),
  message: z.string().min(1).max(1024).optional(),
  httpStatus: z.number().int().min(400).max(599).optional(),
  timestamp: IsoTimestampSchema.optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

// ============================================================================
// Inferred Type Aliases
// ============================================================================

export type RebacAstNodeKind = z.infer<typeof RebacAstNodeKindSchema>;
export type RebacAstNode = z.infer<typeof RebacAstNodeSchema>;
export type RebacPolicyDag = z.infer<typeof RebacPolicyDagSchema>;
export type SharedRebacOperation = z.infer<typeof SharedRebacOperationSchema>;
export type SharedRebacRequest = z.infer<typeof SharedRebacRequestSchema>;

// Compile-time structural compatibility assertions with shared OWN-19 types
type AssertTrue<T extends true> = T;
export type _AssertObjectRefCompatible = AssertTrue<
  Own19ObjectRef extends z.infer<typeof Own19ObjectRefSchema> ? true : false
>;
export type _AssertConsistencyCompatible = AssertTrue<
  Own19ConsistencyMode extends z.infer<typeof Own19ConsistencyModeSchema> ? true : false
>;
export type _AssertStateRecordCompatible = AssertTrue<
  FmgmakeCoreF01StateRecord extends z.infer<typeof FmgmakeCoreF01StateSchema> ? true : false
>;
export type _AssertCloudEventCompatible = AssertTrue<
  Own19CloudEvent extends z.infer<typeof Own19CloudEventSchema> ? true : false
>;
export type _AssertErrorEnvelopeCompatible = AssertTrue<
  Ses2ErrorEnvelope extends z.infer<typeof Ses2ErrorEnvelopeSchema> ? true : false
>;

// ============================================================================
// Deterministic Canonicalization & SHA-256 Audit Checksums
// ============================================================================

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }

  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (Array.isArray(value)) {
    const serializedItems = value.map((item) => (item === undefined ? "null" : canonicalizeJson(item)));
    return `[${serializedItems.join(",")}]`;
  }

  if (isPlainRecord(value)) {
    const keys = Object.keys(value).toSorted();
    const entries: string[] = [];

    for (const key of keys) {
      const propValue = value[key];
      if (propValue === undefined) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
    }

    return `{${entries.join(",")}}`;
  }

  return "null";
}

export function sha256Hex(input: string): string {
  return hash("sha256", input, "hex");
}

export interface AuditChecksumInput {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: FmgmakeCoreF01Status;
  readonly payloadJson: string;
  readonly previousChecksum?: string;
}

export function computeAuditChecksum(input: AuditChecksumInput): string {
  // This fixed envelope contains strings only. Preserve canonical key order while
  // avoiding a recursive sort and re-escaping the full payload at each checkpoint.
  const canonicalPayload = JSON.stringify({
    contractId: OWN19_CONTRACT_ID,
    idempotencyKey: input.idempotencyKey,
    payloadJson: input.payloadJson,
    previousChecksum: input.previousChecksum ?? "GENESIS",
    status: input.status,
    tenantId: input.tenantId,
  });
  return sha256Hex(canonicalPayload);
}

// ============================================================================
// Bounded-Complexity AST/DAG Policy Validator & Compiler
// ============================================================================

export type DagValidationErrorCode =
  | "DAG_NODE_LIMIT_EXCEEDED"
  | "DAG_EDGE_LIMIT_EXCEEDED"
  | "DAG_DEPTH_LIMIT_EXCEEDED"
  | "DAG_CYCLE_DETECTED"
  | "DAG_DUPLICATE_NODE"
  | "DAG_DANGLING_DEPENDENCY";

export class DagValidationError extends Error {
  public readonly code: DagValidationErrorCode;
  public readonly httpStatus: number = 400;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(
    code: DagValidationErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(message);
    this.name = "DagValidationError";
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CompiledPolicyDag {
  readonly valid: true;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly maxDepth: number;
  readonly canonicalOrder: ReadonlyArray<string>;
  readonly canonicalDigestSha256: string;
}

export function validateAndCompilePolicyDag(dag: z.infer<typeof RebacPolicyDagSchema>): CompiledPolicyDag {
  const nodes = dag.nodes;

  if (nodes.length > MAX_DAG_NODES) {
    throw new DagValidationError(
      "DAG_NODE_LIMIT_EXCEEDED",
      `Policy DAG node count (${nodes.length}) exceeds maximum bound (${MAX_DAG_NODES})`,
      { nodeCount: nodes.length, maxNodes: MAX_DAG_NODES }
    );
  }

  const nodeMap = new Map<string, RebacAstNode>();
  for (const node of nodes) {
    if (nodeMap.has(node.id)) {
      throw new DagValidationError(
        "DAG_DUPLICATE_NODE",
        `Duplicate policy DAG node id detected: "${node.id}"`,
        { nodeId: node.id }
      );
    }
    nodeMap.set(node.id, node);
  }

  let edgeCount = 0;
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of nodes) {
    adjacency.set(node.id, []);
    inDegree.set(node.id, 0);
  }

  for (const node of nodes) {
    const uniqueDeps = new Set<string>();

    for (const depId of node.dependsOn) {
      edgeCount += 1;
      if (edgeCount > MAX_DAG_EDGES) {
        throw new DagValidationError(
          "DAG_EDGE_LIMIT_EXCEEDED",
          `Policy DAG edge count (${edgeCount}) exceeds maximum bound (${MAX_DAG_EDGES})`,
          { edgeCount, maxEdges: MAX_DAG_EDGES }
        );
      }

      if (!nodeMap.has(depId)) {
        throw new DagValidationError(
          "DAG_DANGLING_DEPENDENCY",
          `Policy DAG node "${node.id}" references missing dependency "${depId}"`,
          { nodeId: node.id, missingDependencyId: depId }
        );
      }

      if (depId === node.id) {
        throw new DagValidationError(
          "DAG_CYCLE_DETECTED",
          `Self-referential cycle detected on policy DAG node "${node.id}"`,
          { cycleNodes: [node.id] }
        );
      }

      if (!uniqueDeps.has(depId)) {
        uniqueDeps.add(depId);
        const dependents = adjacency.get(depId);
        if (dependents !== undefined) {
          dependents.push(node.id);
        }
        inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
      }
    }
  }

  // Kahn's algorithm with deterministic lexicographic tie-breaking
  let readyQueue: string[] = [];
  const depthByNode = new Map<string, number>();

  for (const [nodeId, degree] of inDegree.entries()) {
    if (degree === 0) {
      readyQueue.push(nodeId);
      depthByNode.set(nodeId, 1);
    }
  }
  readyQueue = readyQueue.toSorted(compareCodeUnits);

  const canonicalOrder: string[] = [];

  while (readyQueue.length > 0) {
    const currentId = readyQueue.shift();
    if (currentId === undefined) {
      break;
    }

    canonicalOrder.push(currentId);
    const currentDepth = depthByNode.get(currentId) ?? 1;
    const dependents = adjacency.get(currentId) ?? [];

    let queueMutated = false;
    for (const dependentId of dependents) {
      const candidateDepth = currentDepth + 1;
      const existingDepth = depthByNode.get(dependentId) ?? 1;
      if (candidateDepth > existingDepth) {
        depthByNode.set(dependentId, candidateDepth);
      }

      const nextDegree = (inDegree.get(dependentId) ?? 1) - 1;
      inDegree.set(dependentId, nextDegree);
      if (nextDegree === 0) {
        readyQueue.push(dependentId);
        queueMutated = true;
      }
    }

    if (queueMutated) {
      readyQueue = readyQueue.toSorted(compareCodeUnits);
    }
  }

  if (canonicalOrder.length !== nodes.length) {
    const cycleNodes = nodes
      .map((n) => n.id)
      .filter((id) => (inDegree.get(id) ?? 0) > 0)
      .toSorted(compareCodeUnits);

    throw new DagValidationError(
      "DAG_CYCLE_DETECTED",
      `Cycle detected in policy DAG involving ${cycleNodes.length} node(s)`,
      { cycleNodes }
    );
  }

  let maxDepth = 0;
  for (const depth of depthByNode.values()) {
    if (depth > maxDepth) {
      maxDepth = depth;
    }
  }

  if (maxDepth > MAX_DAG_DEPTH) {
    throw new DagValidationError(
      "DAG_DEPTH_LIMIT_EXCEEDED",
      `Policy DAG max depth (${maxDepth}) exceeds maximum bound (${MAX_DAG_DEPTH})`,
      { maxDepth, maxAllowedDepth: MAX_DAG_DEPTH }
    );
  }

  const canonicalNodes = canonicalOrder.map((id) => {
    const node = nodeMap.get(id);
    if (node === undefined) {
      throw new DagValidationError(
        "DAG_DANGLING_DEPENDENCY",
        `Internal compilation invariant failed for node "${id}"`,
        { nodeId: id }
      );
    }
    return {
      id: node.id,
      kind: node.kind,
      label: node.label,
      dependsOn: [...node.dependsOn].toSorted(compareCodeUnits),
      attributes: node.attributes ?? null,
    };
  });

  const canonicalDigestSha256 = sha256Hex(
    canonicalizeJson({
      contract: OWN19_REBAC_GRPC_CONTRACT,
      nodeCount: nodes.length,
      edgeCount,
      maxDepth,
      canonicalOrder,
      nodes: canonicalNodes,
    })
  );

  return {
    valid: true,
    nodeCount: nodes.length,
    edgeCount,
    maxDepth,
    canonicalOrder,
    canonicalDigestSha256,
  };
}

// ============================================================================
// OpenMLS E2EE No-Downgrade Validator (contracts.e2ee.openmls.v1)
// ============================================================================

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OWN19_E2EE_DOWNGRADE_FORBIDDEN" as const;
  public readonly httpStatus: number = 422;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "OpenMlsDowngradeError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const FORBIDDEN_WEAK_CIPHER_PATTERN =
  /(?:^|[_-])(none|null|plain|plaintext|cleartext|unencrypted|rc4|des|3des|md5|sha1)(?:$|[_-])/i;

function extractCipherSuiteStrengthBits(cipherSuite: string): number {
  const normalized = cipherSuite.trim();
  if (normalized.length === 0 || FORBIDDEN_WEAK_CIPHER_PATTERN.test(normalized)) {
    return 0;
  }

  if (/AES[-_]?256|CHACHA20[-_]?POLY1305|^MLS_256_/i.test(normalized)) {
    return 256;
  }

  if (/AES[-_]?192|^MLS_192_/i.test(normalized)) {
    return 192;
  }

  if (/AES[-_]?128|^MLS_128_/i.test(normalized)) {
    return 128;
  }

  return 0;
}

const SECURITY_MODE_RANK: Readonly<Record<OpenMlsRoomMetadata["securityMode"], number>> = Object.freeze({
  e2ee_required: 1,
  e2ee_mls_ratchet: 2,
});

export function validateOpenMlsNoDowngrade(
  incoming: unknown,
  existingRoom?: OpenMlsRoomMetadata
): OpenMlsValidationResult {
  if (!isPlainRecord(incoming)) {
    throw new OpenMlsDowngradeError(
      "OpenMLS metadata must be a valid object adhering to contracts.e2ee.openmls.v1",
      { contract: OWN19_OPENMLS_CONTRACT }
    );
  }

  if (incoming["allowDowngrade"] !== false) {
    throw new OpenMlsDowngradeError(
      "OpenMLS allowDowngrade must be strictly false; E2EE downgrade is forbidden",
      {
        contract: OWN19_OPENMLS_CONTRACT,
        receivedAllowDowngrade: incoming["allowDowngrade"],
      }
    );
  }

  if (incoming["securityMode"] !== "e2ee_required" && incoming["securityMode"] !== "e2ee_mls_ratchet") {
    throw new OpenMlsDowngradeError(
      `Unsupported or non-E2EE securityMode "${String(incoming["securityMode"])}" is forbidden`,
      {
        contract: OWN19_OPENMLS_CONTRACT,
        receivedSecurityMode: incoming["securityMode"],
      }
    );
  }

  const parsedResult = OpenMlsRoomMetadataSchema.safeParse(incoming);
  if (!parsedResult.success) {
    throw new OpenMlsDowngradeError(
      "OpenMLS room metadata failed strict contracts.e2ee.openmls.v1 validation",
      {
        contract: OWN19_OPENMLS_CONTRACT,
        issues: parsedResult.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      }
    );
  }

  const room: OpenMlsRoomMetadata = parsedResult.data;
  const incomingStrengthBits = extractCipherSuiteStrengthBits(room.cipherSuite);

  if (incomingStrengthBits < 128) {
    throw new OpenMlsDowngradeError(
      `OpenMLS cipherSuite "${room.cipherSuite}" does not meet minimum 128-bit AEAD security requirement`,
      {
        contract: OWN19_OPENMLS_CONTRACT,
        roomId: room.roomId,
        cipherSuite: room.cipherSuite,
        strengthBits: incomingStrengthBits,
      }
    );
  }

  if (existingRoom !== undefined) {
    if (
      room.tenantId !== existingRoom.tenantId ||
      room.roomId !== existingRoom.roomId ||
      room.groupId !== existingRoom.groupId
    ) {
      throw new OpenMlsDowngradeError(
        "OpenMLS room identity mismatch (tenantId, roomId, or groupId cannot change for an existing room)",
        {
          contract: OWN19_OPENMLS_CONTRACT,
          expected: {
            tenantId: existingRoom.tenantId,
            roomId: existingRoom.roomId,
            groupId: existingRoom.groupId,
          },
          received: {
            tenantId: room.tenantId,
            roomId: room.roomId,
            groupId: room.groupId,
          },
        }
      );
    }

    if (room.epoch === existingRoom.epoch && room.treeHashSha256 !== existingRoom.treeHashSha256) {
      throw new OpenMlsDowngradeError("An MLS epoch cannot change its tree hash");
    }

    if (room.epoch < existingRoom.epoch) {
      throw new OpenMlsDowngradeError(
        `OpenMLS epoch rollback detected for room "${room.roomId}": incoming epoch ${room.epoch} < existing epoch ${existingRoom.epoch}`,
        {
          contract: OWN19_OPENMLS_CONTRACT,
          roomId: room.roomId,
          existingEpoch: existingRoom.epoch,
          incomingEpoch: room.epoch,
        }
      );
    }

    const existingModeRank = SECURITY_MODE_RANK[existingRoom.securityMode];
    const incomingModeRank = SECURITY_MODE_RANK[room.securityMode];
    if (incomingModeRank < existingModeRank) {
      throw new OpenMlsDowngradeError(
        `OpenMLS securityMode downgrade detected for room "${room.roomId}": "${existingRoom.securityMode}" -> "${room.securityMode}"`,
        {
          contract: OWN19_OPENMLS_CONTRACT,
          roomId: room.roomId,
          existingSecurityMode: existingRoom.securityMode,
          incomingSecurityMode: room.securityMode,
        }
      );
    }

    const existingStrengthBits = extractCipherSuiteStrengthBits(existingRoom.cipherSuite);
    if (incomingStrengthBits < existingStrengthBits) {
      throw new OpenMlsDowngradeError(
        `OpenMLS cipherSuite downgrade detected for room "${room.roomId}": ${existingStrengthBits}-bit ("${existingRoom.cipherSuite}") -> ${incomingStrengthBits}-bit ("${room.cipherSuite}")`,
        {
          contract: OWN19_OPENMLS_CONTRACT,
          roomId: room.roomId,
          existingCipherSuite: existingRoom.cipherSuite,
          incomingCipherSuite: room.cipherSuite,
          existingStrengthBits,
          incomingStrengthBits,
        }
      );
    }
  }

  return {
    valid: true,
    contract: OWN19_OPENMLS_CONTRACT,
    roomId: room.roomId,
    tenantId: room.tenantId,
    epoch: room.epoch,
    cipherSuite: room.cipherSuite,
    securityMode: room.securityMode,
    treeHashSha256: room.treeHashSha256,
    downgradeAttempted: false,
    downgradeBlocked: true,
    validatedAt: new Date().toISOString(),
  };
}
