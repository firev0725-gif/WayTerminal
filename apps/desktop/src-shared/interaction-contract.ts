import { z } from 'zod';

import {
  persistenceErrorCodes,
  terminalRunRecordSchema,
  workspaceCatalogSnapshotSchema,
  type WorkspaceCreateRequest,
  type WorkspaceOpenRequest,
  type WorkspaceRenameRequest,
  type WorkspaceSelectRootResult
} from './persistence-contract';

export const interactionChannels = {
  markRead: 'interaction:markRead',
  changed: 'interaction:changed',
  failure: 'interaction:failure'
} as const;

export const sessionInteractionStateSchema = z
  .object({
    sessionId: z.uuid(),
    workspaceId: z.uuid(),
    revision: z.number().int().nonnegative(),
    latestRun: terminalRunRecordSchema.nullable(),
    hasActiveRun: z.boolean(),
    unreadOutput: z.boolean()
  })
  .strict();

export type SessionInteractionState = z.infer<
  typeof sessionInteractionStateSchema
>;

export const interactionSnapshotSchema = z
  .object({
    sessions: z.array(sessionInteractionStateSchema)
  })
  .strict();

export type InteractionSnapshot = z.infer<
  typeof interactionSnapshotSchema
>;

export type SessionInteractionUpdate = SessionInteractionState;

export const interactionFailureEventSchema = z
  .object({
    code: z.literal('INTERNAL_ERROR'),
    message: z.string().min(1),
    eventType: z.enum(['run-transition', 'pty-output']),
    sessionId: z.uuid(),
    runId: z.uuid()
  })
  .strict();

export type InteractionFailureEvent = z.infer<
  typeof interactionFailureEventSchema
>;

export const interactionWorkspaceCatalogSnapshotSchema =
  workspaceCatalogSnapshotSchema.safeExtend({
    interaction: interactionSnapshotSchema
  });

export type InteractionWorkspaceCatalogSnapshot = z.infer<
  typeof interactionWorkspaceCatalogSnapshotSchema
>;

const interactionWorkspaceCatalogErrorCodeSchema = z.enum([
  ...persistenceErrorCodes,
  'MIGRATION_FAILED',
  'DATABASE_OPEN_FAILED',
  'INVALID_REQUEST'
]);

export const interactionWorkspaceCatalogResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: interactionWorkspaceCatalogSnapshotSchema
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: interactionWorkspaceCatalogErrorCodeSchema,
            message: z.string().min(1)
          })
          .strict()
      })
      .strict()
  ]);

export type InteractionWorkspaceCatalogResult = z.infer<
  typeof interactionWorkspaceCatalogResultSchema
>;

export interface InteractionWorkspaceApi {
  bootstrap(): Promise<InteractionWorkspaceCatalogResult>;
  create(
    request: WorkspaceCreateRequest
  ): Promise<InteractionWorkspaceCatalogResult>;
  rename(
    request: WorkspaceRenameRequest
  ): Promise<InteractionWorkspaceCatalogResult>;
  open(
    request: WorkspaceOpenRequest
  ): Promise<InteractionWorkspaceCatalogResult>;
  selectRoot(): Promise<WorkspaceSelectRootResult>;
}

export const interactionMarkReadRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type InteractionMarkReadRequest = z.infer<
  typeof interactionMarkReadRequestSchema
>;

export const interactionErrorCodes = [
  'INVALID_REQUEST',
  'UNKNOWN_SESSION',
  'SESSION_NOT_ACTIVE',
  'SESSION_NOT_READABLE',
  'STALE_RUN',
  'INTERNAL_ERROR'
] as const;

export type InteractionErrorCode =
  (typeof interactionErrorCodes)[number];

export const interactionErrorSchema = z
  .object({
    code: z.enum(interactionErrorCodes),
    message: z.string().min(1)
  })
  .strict();

export const interactionMarkReadResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: sessionInteractionStateSchema.nullable()
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: interactionErrorSchema
      })
      .strict()
  ]);

export type InteractionMarkReadResult = z.infer<
  typeof interactionMarkReadResultSchema
>;

export interface InteractionApi {
  markRead(
    request: InteractionMarkReadRequest
  ): Promise<InteractionMarkReadResult>;
  onChanged(
    listener: (update: SessionInteractionUpdate) => void
  ): () => void;
  onFailure(
    listener: (failure: InteractionFailureEvent) => void
  ): () => void;
}
