import { decryptAes256Gcm, derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { LongitudinalDiffCreateInput } from "./schemas";

export class HipaaBaaRequiredError extends Error {
  public readonly statusCode: number;

  constructor(message: string) {
    super(message);
    this.name = "HipaaBaaRequiredError";
    this.statusCode = 403;
  }
}

export interface LongitudinalDiffEvaluation {
  readonly day30Score: number | null;
  readonly day90Score: number | null;
  readonly day30Delta: number | null;
  readonly day90Delta: number | null;
  readonly dropoutDetected: boolean;
  readonly r25ReminderScheduled: boolean;
  readonly encryptedNotesCipher: string;
  readonly encryptedNotesIv: string;
  readonly digestSha256: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.clinical.longitudinal_diff.recorded.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly patientKey: string;
      readonly instrument: string;
      readonly day30Delta: number | null;
      readonly day90Delta: number | null;
      readonly r25ReminderScheduled: boolean;
    };
  };
}

export async function evaluateLongitudinalDiff(
  tenantId: string,
  input: LongitudinalDiffCreateInput,
  encryptionSecret: string
): Promise<LongitudinalDiffEvaluation> {
  if (!input.hipaaBaaSigned) {
    throw new HipaaBaaRequiredError(
      "HIPAA BAA attestation is required before storing longitudinal patient/client clinical scores"
    );
  }

  const day30Score = input.day30Score ?? null;
  const day90Score = input.day90Score ?? null;
  const day30Delta = day30Score === null ? null : Number((day30Score - input.baselineScore).toFixed(2));
  const day90Delta = day90Score === null ? null : Number((day90Score - input.baselineScore).toFixed(2));
  const dropoutDetected = day30Score === null || day90Score === null;
  const r25ReminderScheduled = dropoutDetected;

  const aesKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  const encrypted = await encryptAes256Gcm(aesKey, input.clinicianNotes);
  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      patientKey: input.patientKey,
      instrument: input.instrument,
      baselineScore: input.baselineScore,
      day30Delta,
      day90Delta,
    })
  );

  return {
    day30Score,
    day90Score,
    day30Delta,
    day90Delta,
    dropoutDetected,
    r25ReminderScheduled,
    encryptedNotesCipher: encrypted.cipherHex,
    encryptedNotesIv: encrypted.ivHex,
    digestSha256,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.clinical.longitudinal_diff.recorded.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f62`,
      id: `clin-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        patientKey: input.patientKey,
        instrument: input.instrument,
        day30Delta,
        day90Delta,
        r25ReminderScheduled,
      },
    },
  };
}

export async function decryptClinicianNotes(
  encryptionSecret: string,
  cipherHex: string,
  ivHex: string
): Promise<string> {
  const aesKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  return decryptAes256Gcm(aesKey, cipherHex, ivHex);
}
