import { z } from 'zod';

import { persistenceErrorCodes } from './persistence-contract';

export const promptChannels = {
  load: 'prompt:load',
  saveDraft: 'prompt:saveDraft',
  send: 'prompt:send'
} as const;

export const PROMPT_HISTORY_LIMIT = 50;
export const PROMPT_MAX_BYTES = 1_048_576;

export const promptDraftSchema = z
  .object({
    content: z.string(),
    updatedAt: z.string().min(1).nullable()
  })
  .strict();

export type PromptDraft = z.infer<typeof promptDraftSchema>;

export const promptHistoryEntrySchema = z
  .object({
    submissionId: z.uuid(),
    sessionId: z.uuid(),
    runId: z.uuid(),
    content: z.string(),
    createdAt: z.string().min(1)
  })
  .strict();

export type PromptHistoryEntry = z.infer<
  typeof promptHistoryEntrySchema
>;

export const promptComposerSnapshotSchema = z
  .object({
    sessionId: z.uuid(),
    draft: promptDraftSchema,
    history: z.array(promptHistoryEntrySchema)
  })
  .strict();

export type PromptComposerSnapshot = z.infer<
  typeof promptComposerSnapshotSchema
>;

export const promptLoadRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type PromptLoadRequest = z.infer<
  typeof promptLoadRequestSchema
>;

export const savePromptDraftSchema = z
  .object({
    sessionId: z.uuid(),
    content: z.string()
  })
  .strict();

export type SavePromptDraft = z.infer<
  typeof savePromptDraftSchema
>;

export const promptSubmissionSchema = z
  .object({
    submissionId: z.uuid(),
    sessionId: z.uuid(),
    runId: z.uuid(),
    content: z.string()
  })
  .strict();

export type PromptSubmission = z.infer<
  typeof promptSubmissionSchema
>;

export const promptErrorCodes = [
  ...persistenceErrorCodes,
  'INVALID_REQUEST',
  'SESSION_NOT_ACTIVE',
  'SESSION_NOT_READABLE',
  'STALE_RUN',
  'EMPTY_PROMPT',
  'PROMPT_TOO_LARGE',
  'PROMPT_DELIVERY_UNKNOWN',
  'PROMPT_DELIVERED_PERSISTENCE_FAILED'
] as const;

export type PromptErrorCode =
  (typeof promptErrorCodes)[number];

export const promptComposerResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: promptComposerSnapshotSchema
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: z.enum(promptErrorCodes),
            message: z.string().min(1)
          })
          .strict()
      })
      .strict()
  ]);

export type PromptComposerResult = z.infer<
  typeof promptComposerResultSchema
>;

export const promptSendResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: z
          .object({
            delivery: z.literal('delivered'),
            snapshot: promptComposerSnapshotSchema
          })
          .strict()
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: z.enum(promptErrorCodes),
            message: z.string().min(1),
            delivery: z.enum([
              'not-delivered',
              'unknown',
              'delivered'
            ])
          })
          .strict()
      })
      .strict()
  ]);

export type PromptSendResult = z.infer<
  typeof promptSendResultSchema
>;

export interface PromptApi {
  load(
    request: PromptLoadRequest
  ): Promise<PromptComposerResult>;
  saveDraft(
    request: SavePromptDraft
  ): Promise<PromptComposerResult>;
  send(
    request: PromptSubmission
  ): Promise<PromptSendResult>;
}
