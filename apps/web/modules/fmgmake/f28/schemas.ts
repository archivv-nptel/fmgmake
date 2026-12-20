import { z } from "zod";

export const BATCH6_CONTRACTS = {
  f26: {
    featureId: "R22-F26",
    contractOwner: "OWN-18",
    contractVersion: "contracts.download.rpc.v1",
    cloudEventType: "com.meridian.r22.r25_branded_email_edge_inbound_reply_pipe.v1",
    routeSlug: "r25-branded-email-edge-inbound-reply-pipe",
    tableName: "fmgmake_comms_delivery_log_f26",
    slaMs: 120,
  },
  f27: {
    featureId: "R22-F27",
    contractOwner: "OWN-19",
    contractVersion: "contracts.auth.rebac.grpc.v1",
    cloudEventType: "com.meridian.r22.sso_saml_oidc_scim_immutable_audit_log.v1",
    routeSlug: "sso-saml-oidc-scim-immutable-audit-log",
    tableName: "fmgmake_enterprise_scim_sync_f27",
    slaMs: 50,
  },
  f28: {
    featureId: "R22-F28",
    contractOwner: "OWN-08",
    contractVersion: "contracts.rag.graph.http.v1",
    cloudEventType: "com.meridian.r22.r42_lightrag_multi_hop_context_enrichment.v1",
    routeSlug: "r42-lightrag-multi-hop-context-enrichment",
    tableName: "fmgmake_graph_sync_entities_f28",
    slaMs: 200,
  },
  f29: {
    featureId: "R22-F29",
    contractOwner: "OWN-09",
    contractVersion: "contracts.audio.tts.http.v1",
    cloudEventType: "com.meridian.r22.r02_multilingual_tts_r10_voice_command_mode.v1",
    routeSlug: "r02-multilingual-tts-r10-voice-command-mode",
    tableName: "fmgmake_audio_media_sessions_f29",
    slaMs: 220,
  },
  f30: {
    featureId: "R22-F30",
    contractOwner: "OWN-02",
    contractVersion: "contracts.pdf.ops.http.v1",
    cloudEventType: "com.meridian.r22.r34_neural_ocr_r43_attachment_ingestion.v1",
    routeSlug: "r34-neural-ocr-r43-attachment-ingestion",
    tableName: "fmgmake_ocr_extraction_jobs_f30",
    slaMs: 180,
  },
} as const;

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const f26EmailEdgeInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  direction: z.enum(["outbound_dkim", "inbound_reply"]).default("outbound_dkim"),
  senderDomain: z
    .string()
    .min(3)
    .max(253)
    .regex(/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/),
  recipientEmail: z.string().email().max(320),
  subject: z.string().min(1).max(240),
  bodyText: z.string().min(1).max(16_384),
  mtaStsPolicyMode: z.enum(["enforce", "testing"]).default("enforce"),
  replyCorrelationId: z.string().min(4).max(128).optional(),
  inboundDkimSignatureHex: z.string().length(64).optional(),
  simulateRelayDegraded: z.boolean().optional(),
});

export type F26EmailEdgeInput = z.infer<typeof f26EmailEdgeInputSchema>;

export const f27SsoScimInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  protocol: z.enum(["saml2", "oidc", "scim2"]),
  scimGroupId: z.string().min(2).max(128),
  rebacObjectRef: z
    .string()
    .min(3)
    .max(160)
    .regex(/^[a-z0-9_-]+:[a-zA-Z0-9._-]+$/),
  rebacRelation: z.enum(["viewer", "analyst", "editor", "admin", "owner"]),
  subjectExternalId: z.string().min(2).max(160),
  assertionPayload: z.string().min(4).max(8_192),
  assertionSignatureHex: z.string().length(64).optional(),
  requireSignedAssertion: z.boolean().default(false),
});

export type F27SsoScimInput = z.infer<typeof f27SsoScimInputSchema>;

export const f28LightRagEdgeSchema = z.object({
  targetEntityKey: z.string().min(1).max(128),
  relation: z.string().min(1).max(64),
  weight: z.number().min(0).max(1).default(0.8),
});

export const f28LightRagInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  sourceDocumentId: z.string().min(2).max(128),
  entityKey: z.string().min(2).max(128),
  entityType: z.enum(["organization", "workflow", "form", "person", "concept", "policy"]),
  queryText: z.string().min(2).max(2_000),
  hopDepth: z.number().int().min(1).max(2).default(2),
  edges: z.array(f28LightRagEdgeSchema).min(1).max(24),
  simulateGraphDegraded: z.boolean().optional(),
});

export type F28LightRagInput = z.infer<typeof f28LightRagInputSchema>;

export const f29VoiceTtsInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  mode: z.enum(["multilingual_tts", "voice_command"]),
  languageCode: z
    .string()
    .min(2)
    .max(16)
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/),
  voiceProfile: z.string().min(2).max(64).default("neural-warm-v1"),
  codec: z.enum(["opus_24k", "pcm_16k"]).default("opus_24k"),
  transcriptOrText: z.string().min(1).max(4_000),
  vadSilenceThresholdMs: z.number().int().min(100).max(2_000).default(350),
  simulateEngineDegraded: z.boolean().optional(),
});

export type F29VoiceTtsInput = z.infer<typeof f29VoiceTtsInputSchema>;

export const f30OcrInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  attachmentName: z.string().min(1).max(255),
  mimeType: z.enum(["application/pdf", "image/png", "image/jpeg", "image/webp"]),
  payloadBase64: z.string().min(4).max(14_000_000),
  pageCount: z.number().int().min(1).max(100).default(1),
  extractedLines: z.array(z.string().min(1).max(500)).min(1).max(64),
  initialConfidence: z.number().min(0).max(1).default(0.91),
  simulateGpuDegraded: z.boolean().optional(),
});

export type F30OcrInput = z.infer<typeof f30OcrInputSchema>;
