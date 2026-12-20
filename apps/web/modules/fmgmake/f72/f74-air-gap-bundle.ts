import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { AirGapBundleRecord } from "./prisma-repositories";
import type { AirGapBundleCreateInput } from "./schemas";

export class AirGapPolicyError extends Error {
  readonly code: "external_egress_prohibited" | "invalid_offline_license";
  readonly status: 400 | 403;

  constructor(code: "external_egress_prohibited" | "invalid_offline_license", message: string) {
    super(message);
    this.name = "AirGapPolicyError";
    this.code = code;
    this.status = code === "external_egress_prohibited" ? 400 : 403;
  }
}

export interface AirGapCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f74.air_gap_bundle.verified";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly bundleKey: string;
    readonly helmChartVersion: string;
    readonly zeroExternalEgress: boolean;
    readonly offlineLicenseValid: boolean;
    readonly manifestSha256: string;
  };
}

export interface AirGapEvaluationResult {
  readonly recordData: Omit<AirGapBundleRecord, "id" | "createdAt" | "updatedAt">;
  readonly helmValuesYaml: string;
  readonly offlineSpicedbSchema: string;
  readonly event: AirGapCloudEvent;
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map((part) => Number(part));
  if (nums.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) {
    return false;
  }
  if (nums[0] === 10 || nums[0] === 127) {
    return true;
  }
  if (nums[0] === 192 && nums[1] === 168) {
    return true;
  }
  return nums[0] === 172 && nums[1] >= 16 && nums[1] <= 31;
}

export function isAirGapEndpointAllowed(endpoint: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") {
    return true;
  }
  if (host.endsWith(".internal") || host.endsWith(".local") || host.endsWith(".svc.cluster.local")) {
    return true;
  }
  return isPrivateIpv4(host);
}

function renderAirGapHelmValues(input: AirGapBundleCreateInput, tenantId: string): string {
  return [
    "# Auto-generated FmgMake Sovereign Air-Gap Helm Values",
    `tenantId: "${tenantId}"`,
    `bundleKey: "${input.bundleKey}"`,
    "global:",
    "  airGapMode: true",
    "  externalEgressPolicy: DENY_ALL",
    `  chartVersion: "${input.helmChartVersion}"`,
    "r38LocalInference:",
    `  endpoint: "${input.localR38Endpoint}"`,
    "  telemetryEnabled: false",
    "spicedb:",
    `  offlineMode: ${input.offlineSpicedbEnabled ? "true" : "false"}`,
    "  datastoreEngine: postgres",
  ].join("\n");
}

const OFFLINE_SPICEDB_SCHEMA = [
  "definition user {}",
  "definition tenant {",
  "  relation owner: user",
  "  relation admin: user",
  "  relation editor: user",
  "  relation viewer: user",
  "  permission manage = owner + admin",
  "  permission write = manage + editor",
  "  permission read = write + viewer",
  "}",
].join("\n");

export async function provisionAirGapBundle(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: AirGapBundleCreateInput;
  readonly degraded?: boolean;
}): Promise<AirGapEvaluationResult> {
  if (!isAirGapEndpointAllowed(params.input.localR38Endpoint)) {
    throw new AirGapPolicyError(
      "external_egress_prohibited",
      `Endpoint "${params.input.localR38Endpoint}" violates zero-external-egress air-gap policy.`
    );
  }

  const derivedSigningKey = await derivePurposeKeyHex(params.signingKey, "hmac-signing");
  const licenseCanonical = `${params.tenantId}:${params.input.bundleKey}:${params.input.licensePayload}`;
  const licenseSignatureHmac = await signHmacSha256(derivedSigningKey, licenseCanonical);

  if (params.input.providedLicenseSignature) {
    const valid = await verifyHmacSha256(
      derivedSigningKey,
      licenseCanonical,
      params.input.providedLicenseSignature
    );
    if (!valid) {
      throw new AirGapPolicyError(
        "invalid_offline_license",
        "Provided offline license HMAC-SHA256 signature failed verification."
      );
    }
  }

  const helmValuesYaml = renderAirGapHelmValues(params.input, params.tenantId);
  const manifestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId: params.tenantId,
      bundleKey: params.input.bundleKey,
      helmChartVersion: params.input.helmChartVersion,
      localR38Endpoint: params.input.localR38Endpoint,
      offlineSpicedbEnabled: params.input.offlineSpicedbEnabled,
      zeroExternalEgress: true,
      helmValuesYaml,
      offlineSpicedbSchema: OFFLINE_SPICEDB_SCHEMA,
      licenseSignatureHmac,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      bundleKey: params.input.bundleKey,
      helmChartVersion: params.input.helmChartVersion,
      localR38Endpoint: params.input.localR38Endpoint,
      zeroExternalEgress: true,
      offlineLicenseValid: true,
      licenseSignatureHmac,
      manifestSha256,
      degraded: Boolean(params.degraded) || !params.input.offlineSpicedbEnabled,
      createdBy: params.actorId,
    },
    helmValuesYaml,
    offlineSpicedbSchema: OFFLINE_SPICEDB_SCHEMA,
    event: {
      specversion: "1.0",
      id: `f74-${manifestSha256.slice(0, 16)}`,
      source: "/api/v2/fmgmake/sovereign-self-hosted-air-gap-bundle",
      type: "fmgmake.r22.f74.air_gap_bundle.verified",
      time: new Date().toISOString(),
      subject: params.input.bundleKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        bundleKey: params.input.bundleKey,
        helmChartVersion: params.input.helmChartVersion,
        zeroExternalEgress: true,
        offlineLicenseValid: true,
        manifestSha256,
      },
    },
  };
}
