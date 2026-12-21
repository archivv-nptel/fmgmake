import "server-only";
import { checkAuthzedHealth, isAuthzedEnabled } from "@/lib/authzed";
import { getRevisionedClient } from "@/lib/authzed/client";
import { SharedAuthzedRebacAdapter } from "../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import { SharedAuthzedRebacService } from "../../../../core/shared/shared_authzed_spicedb_rebac_service_service";
import { localGraph } from "./local-graph";
import { checkpointStore } from "./store";

function createDefaultRuntime(): {
  adapter: SharedAuthzedRebacAdapter;
  service: SharedAuthzedRebacService;
} {
  const authzedEnabled = isAuthzedEnabled();
  const adapter = new SharedAuthzedRebacAdapter({
    authzedClient: authzedEnabled ? getRevisionedClient() : null,
    localGraph: authzedEnabled ? undefined : localGraph,
    standaloneLocalOnly: !authzedEnabled,
    healthProbe: authzedEnabled
      ? async () => {
          const result = await checkAuthzedHealth();
          return result.status === "healthy";
        }
      : undefined,
  });
  const service = new SharedAuthzedRebacService({ adapter, store: checkpointStore });
  return { adapter, service };
}

let runtime: ReturnType<typeof createDefaultRuntime> | undefined;
export const getRebacRuntime = () => (runtime ??= createDefaultRuntime());
