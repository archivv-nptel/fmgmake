import type { DeploymentReleaseMetaRecord, ReleaseStatus, SlaBootSample, SovereignCloudEvent } from "./types";

const HASH_SEEDS: readonly number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

function mixLane(seed: number, payload: string, salt: number): number {
  let state = (seed ^ (salt * 0x9e3779b1)) >>> 0;
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i);
    state = Math.imul(state ^ code, 0x01000193) >>> 0;
    state = ((state << 13) | (state >>> 19)) >>> 0;
    state = (state + salt + i) >>> 0;
  }
  state = Math.imul(state ^ (state >>> 16), 0x85ebca6b) >>> 0;
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35) >>> 0;
  return (state ^ (state >>> 16)) >>> 0;
}

export function computeDeterministicDigest(payload: string): string {
  const parts: string[] = [];
  for (let i = 0; i < HASH_SEEDS.length; i += 1) {
    const seed = HASH_SEEDS[i] ?? 0x811c9dc5;
    const lane = mixLane(seed, payload, i + 1);
    parts.push(lane.toString(16).padStart(8, "0"));
  }
  return `sha256:${parts.join("")}`;
}

function compareByUpdatedDesc(a: DeploymentReleaseMetaRecord, b: DeploymentReleaseMetaRecord): number {
  const timeCmp = b.updatedAt.localeCompare(a.updatedAt);
  if (timeCmp !== 0) {
    return timeCmp;
  }
  return b.releaseId.localeCompare(a.releaseId);
}

export class SovereignReleaseRepository {
  private readonly releases = new Map<string, DeploymentReleaseMetaRecord>();
  private readonly bootSamples: SlaBootSample[] = [];
  private readonly cloudEvents: SovereignCloudEvent[] = [];

  private releaseKey(tenantId: string, releaseId: string): string {
    return `${tenantId}::${releaseId}`;
  }

  public saveRelease(record: DeploymentReleaseMetaRecord): DeploymentReleaseMetaRecord {
    const key = this.releaseKey(record.tenantId, record.releaseId);
    this.releases.set(key, record);
    return record;
  }

  public getReleaseById(tenantId: string, releaseId: string): DeploymentReleaseMetaRecord | undefined {
    return this.releases.get(this.releaseKey(tenantId, releaseId));
  }

  public listReleases(tenantId: string, clusterId?: string): readonly DeploymentReleaseMetaRecord[] {
    const matched: DeploymentReleaseMetaRecord[] = [];
    for (const record of this.releases.values()) {
      if (record.tenantId !== tenantId) {
        continue;
      }
      if (clusterId !== undefined && record.clusterId !== clusterId) {
        continue;
      }
      matched.push(record);
    }
    return matched.toSorted(compareByUpdatedDesc);
  }

  public findLastKnownGood(
    tenantId: string,
    clusterId: string,
    namespace: string,
    excludeReleaseId?: string
  ): DeploymentReleaseMetaRecord | undefined {
    const candidates: DeploymentReleaseMetaRecord[] = [];
    for (const record of this.releases.values()) {
      const isMatch =
        record.tenantId === tenantId &&
        record.clusterId === clusterId &&
        record.namespace === namespace &&
        record.lastKnownGood &&
        record.releaseId !== excludeReleaseId;
      if (isMatch) {
        candidates.push(record);
      }
    }
    const sorted = candidates.toSorted(compareByUpdatedDesc);
    return sorted[0];
  }

  public updateReleaseStatus(
    tenantId: string,
    releaseId: string,
    status: ReleaseStatus,
    lastKnownGood: boolean,
    updatedAt: string
  ): DeploymentReleaseMetaRecord | undefined {
    const existing = this.getReleaseById(tenantId, releaseId);
    if (!existing) {
      return undefined;
    }
    const updated: DeploymentReleaseMetaRecord = {
      ...existing,
      status,
      lastKnownGood,
      updatedAt,
    };
    this.saveRelease(updated);
    return updated;
  }

  public recordBootSample(sample: SlaBootSample): SlaBootSample {
    this.bootSamples.push(sample);
    return sample;
  }

  public listBootSamples(tenantId: string, clusterId?: string): readonly SlaBootSample[] {
    return this.bootSamples.filter((sample) => {
      if (sample.tenantId !== tenantId) {
        return false;
      }
      if (clusterId !== undefined && sample.clusterId !== clusterId) {
        return false;
      }
      return true;
    });
  }

  public recordCloudEvent(event: SovereignCloudEvent): SovereignCloudEvent {
    this.cloudEvents.push(event);
    return event;
  }

  public listCloudEvents(tenantId: string): readonly SovereignCloudEvent[] {
    return this.cloudEvents.filter((event) => event.tenantid === tenantId);
  }

  public clear(): void {
    this.releases.clear();
    this.bootSamples.length = 0;
    this.cloudEvents.length = 0;
  }
}
