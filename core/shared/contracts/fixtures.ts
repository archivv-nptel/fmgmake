import {
  OWN19_POLICY_DAG_LIMITS,
  type OpenMlsRoomMetadata,
  type Own19CheckPermissionRequest,
  type Own19CompilePolicyDagRequest,
  type Own19ValidateOpenMlsRoomRequest,
  type Own19WireAstNode,
  type Own19WriteRelationshipsRequest,
} from "./own19_rebac_openmls_v1";

const DEFAULT_TENANT_ID = "tenant_r22_alpha";
const SECONDARY_TENANT_ID = "tenant_r22_beta";
const DEFAULT_ZED_TOKEN = "GhIKCgiB8p+rBhACGgQyMjAx";
const DEFAULT_TREE_HASH_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface CheckPermissionFixtureOverrides {
  tenantId?: string;
  correlationId?: string;
  payload?: Partial<Omit<Own19CheckPermissionRequest["payload"], "operation">>;
}

export interface WriteRelationshipsFixtureOverrides {
  tenantId?: string;
  correlationId?: string;
  payload?: Partial<Omit<Own19WriteRelationshipsRequest["payload"], "operation">>;
}

export interface PolicyDagFixtureOverrides {
  tenantId?: string;
  correlationId?: string;
  nodes?: ReadonlyArray<Own19WireAstNode>;
}

export interface OpenMlsRoomFixtureOverrides {
  tenantId?: string;
  correlationId?: string;
  room?: Partial<OpenMlsRoomMetadata>;
}

export interface DowngradeOpenMlsRequestFixture {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id: string;
  payload: {
    operation: "validate_e2ee_room";
    room: Omit<OpenMlsRoomMetadata, "securityMode" | "allowDowngrade"> & {
      securityMode: "plaintext_downgrade";
      allowDowngrade: true;
    };
  };
}

export interface CrossTenantIdorFixture {
  headerTenantId: string;
  bodyTenantId: string;
  targetResourceTenantId: string;
  idempotencyKey: string;
  request: Own19CheckPermissionRequest;
}

export function createValidCheckPermissionRequest(
  overrides: CheckPermissionFixtureOverrides = {}
): Own19CheckPermissionRequest {
  const tenantId = overrides.tenantId ?? DEFAULT_TENANT_ID;
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    correlation_id: overrides.correlationId ?? "corr-r22-f01-check-0001",
    payload: {
      operation: "check_permission",
      resource: {
        objectType: "workspace",
        objectId: `${tenantId}:ws_001`,
      },
      permission: "edit",
      subject: {
        object: {
          objectType: "user",
          objectId: "usr_alice_001",
        },
      },
      consistency: "at_least_as_fresh",
      zedToken: DEFAULT_ZED_TOKEN,
      ...overrides.payload,
    },
  };
}

export function createValidWriteRelationshipsRequest(
  overrides: WriteRelationshipsFixtureOverrides = {}
): Own19WriteRelationshipsRequest {
  const tenantId = overrides.tenantId ?? DEFAULT_TENANT_ID;
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    correlation_id: overrides.correlationId ?? "corr-r22-f01-write-0001",
    payload: {
      operation: "write_relationships",
      updates: [
        {
          operation: "touch",
          resource: {
            objectType: "workspace",
            objectId: `${tenantId}:ws_001`,
          },
          relation: "editor",
          subject: {
            object: {
              objectType: "user",
              objectId: "usr_alice_001",
            },
          },
        },
        {
          operation: "touch",
          resource: {
            objectType: "survey",
            objectId: `${tenantId}:srv_001`,
          },
          relation: "parent_workspace",
          subject: {
            object: {
              objectType: "workspace",
              objectId: `${tenantId}:ws_001`,
            },
          },
        },
      ],
      ...overrides.payload,
    },
  };
}

export function createValidPolicyDagRequest(
  overrides: PolicyDagFixtureOverrides = {}
): Own19CompilePolicyDagRequest {
  const tenantId = overrides.tenantId ?? DEFAULT_TENANT_ID;
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    correlation_id: overrides.correlationId ?? "corr-r22-f01-dag-0001",
    payload: {
      operation: "compile_policy_dag",
      dag: {
        nodes: overrides.nodes ?? [
          {
            id: "node_org_admin",
            kind: "relation",
            label: "organization#admin",
            dependsOn: [],
          },
          {
            id: "node_ws_editor",
            kind: "relation",
            label: "workspace#editor",
            dependsOn: [],
          },
          {
            id: "node_effective_edit",
            kind: "permission",
            label: "organization#admin + workspace#editor",
            dependsOn: ["node_org_admin", "node_ws_editor"],
          },
        ],
      },
    },
  };
}

export function createCyclicPolicyDagRequest(): Own19CompilePolicyDagRequest {
  return {
    schemaVersion: "v1",
    tenant_id: DEFAULT_TENANT_ID,
    correlation_id: "corr-r22-f01-dag-cyclic-0001",
    payload: {
      operation: "compile_policy_dag",
      dag: {
        nodes: [
          {
            id: "node_a",
            kind: "permission",
            label: "workspace#a",
            dependsOn: ["node_c"],
          },
          {
            id: "node_b",
            kind: "permission",
            label: "workspace#b",
            dependsOn: ["node_a"],
          },
          {
            id: "node_c",
            kind: "permission",
            label: "workspace#c",
            dependsOn: ["node_b"],
          },
        ],
      },
    },
  };
}

export function createOversizedPolicyDagRequest(): Own19CompilePolicyDagRequest {
  const nodeCount = OWN19_POLICY_DAG_LIMITS.maxNodes + 1;
  const nodes: Own19WireAstNode[] = [];

  for (let index = 0; index < nodeCount; index += 1) {
    const id = `node_${String(index).padStart(3, "0")}`;
    nodes.push({
      id,
      kind: index === 0 ? "relation" : "permission",
      label: `workspace#perm_${index}`,
      dependsOn: index > 0 ? [`node_${String(index - 1).padStart(3, "0")}`] : [],
    });
  }

  return {
    schemaVersion: "v1",
    tenant_id: DEFAULT_TENANT_ID,
    correlation_id: "corr-r22-f01-dag-oversized-0001",
    payload: {
      operation: "compile_policy_dag",
      dag: {
        nodes,
      },
    },
  };
}

export function createValidOpenMlsRoomRequest(
  overrides: OpenMlsRoomFixtureOverrides = {}
): Own19ValidateOpenMlsRoomRequest {
  const tenantId = overrides.tenantId ?? DEFAULT_TENANT_ID;
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    correlation_id: overrides.correlationId ?? "corr-r22-f01-openmls-0001",
    payload: {
      operation: "validate_e2ee_room",
      room: {
        roomId: "room_r22_e2ee_001",
        tenantId,
        groupId: "mls_grp_r22_001",
        epoch: 4,
        cipherSuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        securityMode: "e2ee_mls_ratchet",
        treeHashSha256: DEFAULT_TREE_HASH_SHA256,
        allowDowngrade: false,
        memberCount: 6,
        ...overrides.room,
      },
    },
  };
}

export function createDowngradeOpenMlsRequest(): DowngradeOpenMlsRequestFixture {
  return {
    schemaVersion: "v1",
    tenant_id: DEFAULT_TENANT_ID,
    correlation_id: "corr-r22-f01-openmls-downgrade-0001",
    payload: {
      operation: "validate_e2ee_room",
      room: {
        roomId: "room_r22_e2ee_001",
        tenantId: DEFAULT_TENANT_ID,
        groupId: "mls_grp_r22_001",
        epoch: 1,
        cipherSuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        securityMode: "plaintext_downgrade",
        treeHashSha256: DEFAULT_TREE_HASH_SHA256,
        allowDowngrade: true,
        memberCount: 6,
      },
    },
  };
}

export function createCrossTenantIdorFixture(): CrossTenantIdorFixture {
  return {
    headerTenantId: DEFAULT_TENANT_ID,
    bodyTenantId: SECONDARY_TENANT_ID,
    targetResourceTenantId: SECONDARY_TENANT_ID,
    idempotencyKey: "idem-r22-f01-idor-cross-tenant-0001",
    request: createValidCheckPermissionRequest({
      tenantId: SECONDARY_TENANT_ID,
      correlationId: "corr-r22-f01-idor-0001",
      payload: {
        resource: {
          objectType: "workspace",
          objectId: `${SECONDARY_TENANT_ID}:ws_secret_999`,
        },
        permission: "admin",
        subject: {
          object: {
            objectType: "user",
            objectId: "usr_attacker_alpha_001",
          },
        },
        consistency: "fully_consistent",
      },
    }),
  };
}
