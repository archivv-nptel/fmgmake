import "server-only";
import { v1 } from "@authzed/authzed-node";
import { Metadata } from "@grpc/grpc-js";
import type { Own19PermissionCheckPayload } from "../../../../core/shared/contracts/own19_rebac_openmls_v1";
import type { AuthzedClientLike } from "../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";

const consistencyFor = ({ consistency, zedToken }: Own19PermissionCheckPayload): v1.Consistency => {
  if (consistency === "at_least_as_fresh" || consistency === "at_exact_snapshot") {
    if (!zedToken) throw new Error("A ZedToken is required for a revisioned read");
    const revision = { token: zedToken };
    return {
      requirement:
        consistency === "at_least_as_fresh"
          ? { oneofKind: "atLeastAsFresh", atLeastAsFresh: revision }
          : { oneofKind: "atExactSnapshot", atExactSnapshot: revision },
    };
  }
  return {
    requirement:
      consistency === "minimize_latency"
        ? { oneofKind: "minimizeLatency", minimizeLatency: true }
        : { oneofKind: "fullyConsistent", fullyConsistent: true },
  };
};

// Use the existing channel with its configured security and deadline. Only the tenant adapter
// gets this interface. Application permission checks always retain their own consistency policy.
type RevisionChannel = {
  promises: Pick<ReturnType<typeof v1.NewClient>["promises"], "checkPermission" | "writeRelationships">;
};
export const createRevisionedClient = (client: RevisionChannel): AuthzedClientLike => ({
  async checkPermission(check) {
    const { relation, ...object } = check.subject;
    const response = await client.promises.checkPermission({
      consistency: consistencyFor(check),
      context: undefined,
      permission: check.permission,
      resource: check.resource,
      subject: { object, optionalRelation: relation ?? "" },
      withTracing: false,
    });
    const zedToken = response.checkedAt?.token;
    if (!zedToken) throw new Error("Missing SpiceDB read revision");
    return {
      allowed: response.permissionship === v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION,
      zedToken,
    };
  },
  async writeRelationships(updates, options) {
    const response = await client.promises.writeRelationships(
      {
        optionalPreconditions: [],
        updates: updates.map(({ operation, relationship }) => {
          const { relation, ...object } = relationship.subject;
          return {
            operation:
              operation === "touch"
                ? v1.RelationshipUpdate_Operation.TOUCH
                : v1.RelationshipUpdate_Operation.DELETE,
            relationship: {
              ...relationship,
              optionalCaveat: undefined,
              optionalExpiresAt: undefined,
              subject: { object, optionalRelation: relation ?? "" },
            },
          };
        }),
      },
      new Metadata(),
      options ?? {}
    );
    const writtenAt = response.writtenAt?.token;
    if (!writtenAt) throw new Error("Missing SpiceDB write revision");
    return { writtenAt };
  },
});
