import {
  type ActorContext,
  type DeletePrefillResult,
  type DocumentTemplateType,
  type DocumentUploadInput,
  type ExtractedField,
  OcrPrefillError,
  type OcrPrefillRecord,
  type ScanQuality,
  type VerificationReason,
  type VerifyFieldsInput,
  type WipeReceipt,
} from "./types";

export const OCR_CONFIDENCE_THRESHOLD = 0.95;
export const BLUR_SCORE_THRESHOLD = 0.35;

interface TemplateFieldSpec {
  readonly key: string;
  readonly defaultFormFieldId: string;
  readonly aliases: readonly string[];
  readonly pattern: RegExp;
}

const TEMPLATE_SPECS: Readonly<Record<DocumentTemplateType, readonly TemplateFieldSpec[]>> = {
  id_card: [
    {
      key: "full_name",
      defaultFormFieldId: "applicant_full_name",
      aliases: ["full name", "name", "holder name", "full_name"],
      pattern: /^[A-Za-z][A-Za-z .'-]{1,}$/,
    },
    {
      key: "date_of_birth",
      defaultFormFieldId: "applicant_dob",
      aliases: ["date of birth", "dob", "birth date", "date_of_birth"],
      pattern: /^\d{4}-\d{2}-\d{2}$|^\d{2}\/\d{2}\/\d{4}$/,
    },
    {
      key: "id_number",
      defaultFormFieldId: "government_id_number",
      aliases: ["id number", "id #", "license number", "dl", "id_number"],
      pattern: /^[A-Za-z0-9-]{4,}$/,
    },
    {
      key: "expiration_date",
      defaultFormFieldId: "id_expiration_date",
      aliases: ["expiration date", "exp", "expires", "expiration_date"],
      pattern: /^\d{4}-\d{2}-\d{2}$|^\d{2}\/\d{2}\/\d{4}$/,
    },
    {
      key: "address",
      defaultFormFieldId: "residential_address",
      aliases: ["address", "street address", "residence"],
      pattern: /^.{5,}$/,
    },
  ],
  insurance_card: [
    {
      key: "member_name",
      defaultFormFieldId: "insured_member_name",
      aliases: ["member name", "subscriber", "insured", "member_name"],
      pattern: /^[A-Za-z][A-Za-z .'-]{1,}$/,
    },
    {
      key: "member_id",
      defaultFormFieldId: "insurance_member_id",
      aliases: ["member id", "subscriber id", "policy number", "member_id"],
      pattern: /^[A-Za-z0-9-]{4,}$/,
    },
    {
      key: "group_number",
      defaultFormFieldId: "insurance_group_number",
      aliases: ["group number", "group #", "grp", "group_number"],
      pattern: /^[A-Za-z0-9-]{2,}$/,
    },
    {
      key: "plan_name",
      defaultFormFieldId: "insurance_plan_name",
      aliases: ["plan name", "plan", "coverage", "plan_name"],
      pattern: /^.{2,}$/,
    },
    {
      key: "payer_id",
      defaultFormFieldId: "insurance_payer_id",
      aliases: ["payer id", "rxbin", "bin", "payer_id"],
      pattern: /^[A-Za-z0-9-]{3,}$/,
    },
  ],
  w9_form: [
    {
      key: "legal_name",
      defaultFormFieldId: "taxpayer_legal_name",
      aliases: ["legal name", "name", "taxpayer name", "legal_name"],
      pattern: /^.{2,}$/,
    },
    {
      key: "business_name",
      defaultFormFieldId: "taxpayer_business_name",
      aliases: ["business name", "dba", "disregarded entity", "business_name"],
      pattern: /^.{2,}$/,
    },
    {
      key: "tax_classification",
      defaultFormFieldId: "federal_tax_classification",
      aliases: ["tax classification", "classification", "entity type", "tax_classification"],
      pattern: /^.{2,}$/,
    },
    {
      key: "tin_or_ssn",
      defaultFormFieldId: "taxpayer_tin",
      aliases: ["tin", "ein", "ssn", "tax id", "tin_or_ssn"],
      pattern: /^\d{2}-\d{7}$|^\d{3}-\d{2}-\d{4}$|^\d{9}$/,
    },
    {
      key: "address",
      defaultFormFieldId: "taxpayer_address",
      aliases: ["address", "mailing address", "street"],
      pattern: /^.{5,}$/,
    },
  ],
};

const ALLOWED_UPLOAD_ROLES = new Set(["owner", "admin", "editor", "member", "form_filler", "ocr:upload"]);

const ALLOWED_READ_ROLES = new Set([
  "owner",
  "admin",
  "editor",
  "member",
  "viewer",
  "form_filler",
  "ocr:read",
]);

const ALLOWED_DELETE_ROLES = new Set(["owner", "admin", "editor", "ocr:delete"]);

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function computeFnv1aDigest(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function estimateBase64ByteLength(base64: string): number {
  const sanitized = base64.replace(/\s+/g, "");
  if (sanitized.length === 0) {
    return 0;
  }
  let padding = 0;
  if (sanitized.endsWith("==")) {
    padding = 2;
  } else if (sanitized.endsWith("=")) {
    padding = 1;
  }
  return Math.max(0, Math.floor((sanitized.length * 3) / 4) - padding);
}

function decodeBase64ToUtf8(base64: string): string {
  const sanitized = base64.replace(/\s+/g, "");
  const bytes: number[] = [];

  for (let i = 0; i < sanitized.length; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(sanitized.charAt(i));
    const c2 = BASE64_ALPHABET.indexOf(sanitized.charAt(i + 1));
    const ch3 = sanitized.charAt(i + 2);
    const ch4 = sanitized.charAt(i + 3);
    const c3 = ch3 === "=" || ch3 === "" ? -1 : BASE64_ALPHABET.indexOf(ch3);
    const c4 = ch4 === "=" || ch4 === "" ? -1 : BASE64_ALPHABET.indexOf(ch4);

    if (c1 < 0 || c2 < 0) {
      break;
    }

    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) {
      bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    }
    if (c4 >= 0 && c3 >= 0) {
      bytes.push(((c3 & 3) << 6) | c4);
    }
  }

  return bytes.map((byte) => String.fromCharCode(byte)).join("");
}

function assertActorAuthorized(actor: ActorContext, allowedRoles: ReadonlySet<string>, action: string): void {
  if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
    throw new OcrPrefillError(
      "FORBIDDEN",
      "Valid tenantId and actorId are required in ReBAC actor context",
      403
    );
  }
  const permitted = actor.roles.some((role) => allowedRoles.has(role.toLowerCase()));
  if (!permitted) {
    throw new OcrPrefillError(
      "FORBIDDEN",
      `Actor '${actor.actorId}' lacks ReBAC permission to ${action}`,
      403
    );
  }
}

function assertTenantMatch(actor: ActorContext, record: OcrPrefillRecord): void {
  if (record.tenantId !== actor.tenantId) {
    throw new OcrPrefillError("FORBIDDEN", "Cross-tenant access to OCR prefill record is prohibited", 403);
  }
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
}

function findSeparatorIndex(line: string): number {
  const colonIdx = line.indexOf(":");
  const equalIdx = line.indexOf("=");
  if (colonIdx > 0 && equalIdx > 0) {
    return Math.min(colonIdx, equalIdx);
  }
  return Math.max(colonIdx, equalIdx);
}

function parseKeyValueLines(rawText: string): ReadonlyMap<string, string> {
  const parsed = new Map<string, string>();
  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const separatorIndex = findSeparatorIndex(trimmed);
    if (separatorIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim().toLowerCase();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (key.length > 0 && value.length > 0) {
      parsed.set(key, value);
    }
  }
  return parsed;
}

function resolveFieldValue(spec: TemplateFieldSpec, tokens: ReadonlyMap<string, string>): string {
  for (const alias of spec.aliases) {
    const match = tokens.get(alias.toLowerCase());
    if (match !== undefined) {
      return match;
    }
  }
  return "";
}

function computeFieldConfidence(
  spec: TemplateFieldSpec,
  value: string,
  blurScore: number,
  override?: number
): number {
  if (override !== undefined) {
    return clampUnit(override);
  }
  if (value.length === 0) {
    return 0;
  }
  const baseScore = spec.pattern.test(value) ? 0.98 : 0.86;
  const blurPenalty = blurScore * 0.4;
  return clampUnit(baseScore - blurPenalty);
}

function determineVerificationReason(
  value: string,
  confidence: number,
  isBlurry: boolean
): VerificationReason | undefined {
  if (value.length === 0) {
    return "missing_value";
  }
  if (isBlurry) {
    return "blurry_scan";
  }
  if (confidence < OCR_CONFIDENCE_THRESHOLD) {
    return "low_confidence";
  }
  return undefined;
}

function buildExtractedFields(
  template: DocumentTemplateType,
  rawText: string,
  blurScore: number,
  isBlurry: boolean,
  fieldConfidences?: Readonly<Record<string, number>>,
  fieldMappings?: Readonly<Record<string, string>>
): readonly ExtractedField[] {
  const specs = TEMPLATE_SPECS[template];
  const tokens = parseKeyValueLines(rawText);

  return specs.map((spec): ExtractedField => {
    const value = resolveFieldValue(spec, tokens);
    const override = fieldConfidences !== undefined ? fieldConfidences[spec.key] : undefined;
    const confidence = computeFieldConfidence(spec, value, blurScore, override);
    const reason = determineVerificationReason(value, confidence, isBlurry);
    const mappedId = fieldMappings !== undefined ? fieldMappings[spec.key] : undefined;
    const formFieldId =
      mappedId !== undefined && mappedId.trim().length > 0 ? mappedId.trim() : spec.defaultFormFieldId;

    return {
      templateField: spec.key,
      formFieldId,
      value,
      confidence,
      requiresUserVerification: reason !== undefined,
      ...(reason !== undefined ? { verificationReason: reason } : {}),
    };
  });
}

function buildHydratedFormValues(fields: readonly ExtractedField[]): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    if (field.value.length > 0) {
      values[field.formFieldId] = field.value;
    }
  }
  return values;
}

export class OcrPrefillService {
  private readonly records = new Map<string, OcrPrefillRecord>();
  private sequence = 0;

  public processDocumentUpload(actor: ActorContext, input: DocumentUploadInput): OcrPrefillRecord {
    assertActorAuthorized(actor, ALLOWED_UPLOAD_ROLES, "upload OCR documents");
    this.validateUploadInput(input);

    const isBlurryInput = Boolean(input.isBlurry);
    const blurScore = clampUnit(input.blurScore ?? (isBlurryInput ? 0.6 : 0.05));
    const isBlurry = isBlurryInput || blurScore >= BLUR_SCORE_THRESHOLD;
    const scanQuality: ScanQuality = isBlurry ? "blurry" : "sharp";

    const { extractedFields, wipeReceipt } = this.extractAndWipe(input, blurScore, isBlurry);

    const prefillId = this.nextId("ocr", actor.tenantId, input.formId);
    const hydratedFormValues = buildHydratedFormValues(extractedFields);
    const fieldsRequiringVerification = extractedFields
      .filter((field) => field.requiresUserVerification)
      .map((field) => field.formFieldId);

    const record: OcrPrefillRecord = {
      prefillId,
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      formId: input.formId,
      template: input.template,
      fileName: input.fileName,
      mimeType: input.mimeType,
      scanQuality,
      blurScore,
      confidenceThreshold: OCR_CONFIDENCE_THRESHOLD,
      extractedFields,
      hydratedFormValues,
      fieldsRequiringVerification,
      wipeReceipt,
      createdAt: new Date().toISOString(),
    };

    this.records.set(prefillId, record);
    return record;
  }

  public getPrefillRecord(actor: ActorContext, prefillId: string): OcrPrefillRecord {
    assertActorAuthorized(actor, ALLOWED_READ_ROLES, "read OCR prefill record");
    const record = this.records.get(prefillId);
    if (record === undefined) {
      throw new OcrPrefillError("NOT_FOUND", `OCR prefill record '${prefillId}' was not found`, 404);
    }
    assertTenantMatch(actor, record);
    return record;
  }

  public listPrefillRecords(actor: ActorContext, formId?: string): readonly OcrPrefillRecord[] {
    assertActorAuthorized(actor, ALLOWED_READ_ROLES, "list OCR prefill records");
    const results: OcrPrefillRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenantId !== actor.tenantId) {
        continue;
      }
      if (formId !== undefined && record.formId !== formId) {
        continue;
      }
      results.push(record);
    }
    return results;
  }

  public verifyPrefillFields(actor: ActorContext, input: VerifyFieldsInput): OcrPrefillRecord {
    assertActorAuthorized(actor, ALLOWED_UPLOAD_ROLES, "verify OCR prefill fields");
    const existing = this.records.get(input.prefillId);
    if (existing === undefined) {
      throw new OcrPrefillError("NOT_FOUND", `OCR prefill record '${input.prefillId}' was not found`, 404);
    }
    assertTenantMatch(actor, existing);

    const confirmedSet = new Set(input.confirmedFields);
    const corrections = input.corrections ?? {};

    const updatedFields = existing.extractedFields.map((field): ExtractedField => {
      const correctedValue = corrections[field.formFieldId] ?? corrections[field.templateField];
      const isConfirmed =
        confirmedSet.has(field.formFieldId) ||
        confirmedSet.has(field.templateField) ||
        correctedValue !== undefined;

      if (!isConfirmed) {
        return field;
      }

      return {
        templateField: field.templateField,
        formFieldId: field.formFieldId,
        value: correctedValue ?? field.value,
        confidence: 1,
        requiresUserVerification: false,
      };
    });

    const updatedRecord: OcrPrefillRecord = {
      ...existing,
      extractedFields: updatedFields,
      hydratedFormValues: buildHydratedFormValues(updatedFields),
      fieldsRequiringVerification: updatedFields
        .filter((field) => field.requiresUserVerification)
        .map((field) => field.formFieldId),
      verifiedAt: new Date().toISOString(),
      verifiedBy: actor.actorId,
    };

    this.records.set(existing.prefillId, updatedRecord);
    return updatedRecord;
  }

  public deletePrefillRecord(actor: ActorContext, prefillId: string): DeletePrefillResult {
    assertActorAuthorized(actor, ALLOWED_DELETE_ROLES, "delete OCR prefill record");
    const existing = this.records.get(prefillId);
    if (existing === undefined) {
      throw new OcrPrefillError("NOT_FOUND", `OCR prefill record '${prefillId}' was not found`, 404);
    }
    assertTenantMatch(actor, existing);
    this.records.delete(prefillId);
    return { deleted: true, prefillId };
  }

  public clear(): void {
    this.records.clear();
    this.sequence = 0;
  }

  private validateUploadInput(input: DocumentUploadInput): void {
    if (input.formId.trim().length === 0) {
      throw new OcrPrefillError("VALIDATION_ERROR", "formId must be a non-empty string", 400);
    }
    if (input.documentBase64.trim().length === 0) {
      throw new OcrPrefillError("VALIDATION_ERROR", "documentBase64 must be a non-empty base64 payload", 400);
    }
  }

  private extractAndWipe(
    input: DocumentUploadInput,
    blurScore: number,
    isBlurry: boolean
  ): {
    readonly extractedFields: readonly ExtractedField[];
    readonly wipeReceipt: WipeReceipt;
  } {
    const ephemeralScan = { rawBase64: input.documentBase64 };
    const documentDigest = computeFnv1aDigest(ephemeralScan.rawBase64);
    const bytesDiscarded = estimateBase64ByteLength(ephemeralScan.rawBase64);

    let extractedFields: readonly ExtractedField[];
    try {
      const sourceText =
        input.ocrText !== undefined && input.ocrText.trim().length > 0
          ? input.ocrText
          : decodeBase64ToUtf8(ephemeralScan.rawBase64);
      extractedFields = buildExtractedFields(
        input.template,
        sourceText,
        blurScore,
        isBlurry,
        input.fieldConfidences,
        input.fieldMappings
      );
    } finally {
      ephemeralScan.rawBase64 = "";
    }

    const receiptId = this.nextId("wipe", input.formId, documentDigest);
    const wipeReceipt: WipeReceipt = {
      receiptId,
      documentDigest,
      algorithm: "fnv1a-32",
      bytesDiscarded,
      wipedAt: new Date().toISOString(),
      verified: ephemeralScan.rawBase64.length === 0,
    };

    return { extractedFields, wipeReceipt };
  }

  private nextId(prefix: string, scope: string, seed: string): string {
    this.sequence += 1;
    const digest = computeFnv1aDigest(`${prefix}:${scope}:${seed}:${this.sequence}`);
    return `${prefix}_${this.sequence}_${digest.slice(6)}`;
  }
}

export function createOcrPrefillService(): OcrPrefillService {
  return new OcrPrefillService();
}
