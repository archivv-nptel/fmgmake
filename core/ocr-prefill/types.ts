export type DocumentTemplateType = "id_card" | "insurance_card" | "w9_form";

export type ScanQuality = "sharp" | "blurry";

export type VerificationReason = "low_confidence" | "blurry_scan" | "missing_value";

export type OcrPrefillErrorCode = "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_ERROR";

export interface ActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly string[];
}

export interface DocumentUploadInput {
  readonly formId: string;
  readonly template: DocumentTemplateType;
  readonly fileName: string;
  readonly mimeType: string;
  readonly documentBase64: string;
  readonly ocrText?: string;
  readonly isBlurry?: boolean;
  readonly blurScore?: number;
  readonly fieldConfidences?: Readonly<Record<string, number>>;
  readonly fieldMappings?: Readonly<Record<string, string>>;
}

export interface ExtractedField {
  readonly templateField: string;
  readonly formFieldId: string;
  readonly value: string;
  readonly confidence: number;
  readonly requiresUserVerification: boolean;
  readonly verificationReason?: VerificationReason;
}

export interface WipeReceipt {
  readonly receiptId: string;
  readonly documentDigest: string;
  readonly algorithm: "fnv1a-32";
  readonly bytesDiscarded: number;
  readonly wipedAt: string;
  readonly verified: boolean;
}

export interface OcrPrefillRecord {
  readonly prefillId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly formId: string;
  readonly template: DocumentTemplateType;
  readonly fileName: string;
  readonly mimeType: string;
  readonly scanQuality: ScanQuality;
  readonly blurScore: number;
  readonly confidenceThreshold: number;
  readonly extractedFields: readonly ExtractedField[];
  readonly hydratedFormValues: Readonly<Record<string, string>>;
  readonly fieldsRequiringVerification: readonly string[];
  readonly wipeReceipt: WipeReceipt;
  readonly createdAt: string;
  readonly verifiedAt?: string;
  readonly verifiedBy?: string;
}

export interface VerifyFieldsInput {
  readonly prefillId: string;
  readonly confirmedFields: readonly string[];
  readonly corrections?: Readonly<Record<string, string>>;
}

export interface DeletePrefillResult {
  readonly deleted: true;
  readonly prefillId: string;
}

export class OcrPrefillError extends Error {
  public readonly code: OcrPrefillErrorCode;
  public readonly statusCode: number;

  public constructor(code: OcrPrefillErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "OcrPrefillError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
