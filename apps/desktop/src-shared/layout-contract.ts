import { z } from 'zod';

import {
  workspaceLayoutSchema,
  type SplitDirection,
  type WorkspaceLayout
} from './layout-tree';
import {
  DEFAULT_SHELL_PROFILE_ID,
  shellProfileIds
} from './shell-profiles';
import { sessionSchema } from './persistence-contract';

export const layoutChannels = {
  split: 'layout:split',
  /** Atomically create a Session and split it into the active layout. */
  splitCreate: 'layout:splitCreate',
  closePane: 'layout:closePane',
  setActive: 'layout:setActive',
  setRatio: 'layout:setRatio',
  assignPane: 'layout:assignPane',
  reportRendererInvariant: 'layout:reportRendererInvariant'
} as const;

export type { SplitDirection, WorkspaceLayout };

export const workspaceLayoutDtoSchema = workspaceLayoutSchema;
export type WorkspaceLayoutDto = WorkspaceLayout;

export const layoutMutationErrorCodes = [
  'INVALID_REQUEST',
  'INVALID_LAYOUT',
  'UNKNOWN_SESSION',
  'UNKNOWN_WORKSPACE',
  'WORKSPACE_SCOPE_MISMATCH',
  'UNKNOWN_PANE',
  'DUPLICATE_SESSION',
  'SESSION_NOT_IN_LAYOUT',
  'SESSION_ALREADY_IN_LAYOUT',
  'LAST_PANE',
  'INVALID_RATIO',
  'INVALID_CWD',
  'INVALID_WORKSPACE_ROOT',
  'INTERNAL_ERROR'
] as const;

const layoutErrorCodeSchema = z.enum(layoutMutationErrorCodes);

export type LayoutErrorCode = z.infer<typeof layoutErrorCodeSchema>;

export const layoutSplitCreateErrorCodes = [
  ...layoutMutationErrorCodes
] as const;

const layoutSplitCreateErrorCodeSchema = z.enum(
  layoutSplitCreateErrorCodes
);

const layoutFailureSchema = z
  .object({
    ok: z.literal(false),
    error: z
      .object({
        code: layoutErrorCodeSchema,
        message: z.string().min(1)
      })
      .strict()
  })
  .strict();

const layoutSplitCreateFailureSchema = z
  .object({
    ok: z.literal(false),
    error: z
      .object({
        code: layoutSplitCreateErrorCodeSchema,
        message: z.string().min(1)
      })
      .strict()
  })
  .strict();

const layoutSuccessSchema = z
  .object({
    ok: z.literal(true),
    value: workspaceLayoutDtoSchema
  })
  .strict();

export const layoutMutationResultSchema = z.discriminatedUnion('ok', [
  layoutSuccessSchema,
  layoutFailureSchema
]);

export type LayoutMutationResult = z.infer<typeof layoutMutationResultSchema>;

export const layoutSplitRequestSchema = z
  .object({
    targetSessionId: z.uuid(),
    newSessionId: z.uuid(),
    direction: z.enum(['horizontal', 'vertical']),
    placeNew: z.enum(['first', 'second']).optional(),
    ratio: z.number().finite().optional()
  })
  .strict();

export type LayoutSplitRequest = z.infer<typeof layoutSplitRequestSchema>;

export const layoutSplitCreateRequestSchema = z
  .object({
    targetSessionId: z.uuid(),
    direction: z.enum(['horizontal', 'vertical']),
    title: z.string().min(1).max(200),
    shellProfileId: z.enum(shellProfileIds).default(DEFAULT_SHELL_PROFILE_ID),
    cwd: z.string().min(1).max(4_096).optional(),
    placeNew: z.enum(['first', 'second']).optional(),
    ratio: z.number().finite().optional()
  })
  .strict();

export type LayoutSplitCreateRequest = z.input<
  typeof layoutSplitCreateRequestSchema
>;

export const layoutSplitCreateResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: z
        .object({
          session: sessionSchema,
          layout: workspaceLayoutDtoSchema
        })
        .strict()
    })
    .strict(),
  layoutSplitCreateFailureSchema
]);

export type LayoutSplitCreateResult = z.infer<
  typeof layoutSplitCreateResultSchema
>;

export const layoutClosePaneRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type LayoutClosePaneRequest = z.infer<
  typeof layoutClosePaneRequestSchema
>;

export const layoutSetActiveRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type LayoutSetActiveRequest = z.infer<
  typeof layoutSetActiveRequestSchema
>;

export const layoutSetRatioRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    /** Path from the layout root to the split node (empty = root split). */
    path: z.array(z.enum(['first', 'second'])),
    ratio: z.number().finite()
  })
  .strict();

export type LayoutSetRatioRequest = z.infer<typeof layoutSetRatioRequestSchema>;

export const layoutAssignPaneRequestSchema = z
  .object({
    targetSessionId: z.uuid(),
    sessionId: z.uuid()
  })
  .strict();

export type LayoutAssignPaneRequest = z.infer<
  typeof layoutAssignPaneRequestSchema
>;

export const layoutRendererInvariantCodeSchema = z.enum([
  'INVALID_SPLIT_CONTAINER_SIZE',
  'INVALID_SPLITTER_HANDLE',
  'MISSING_SPLIT_CONTAINER'
]);

export const layoutRendererInvariantRequestSchema = z
  .object({
    code: layoutRendererInvariantCodeSchema,
    message: z.string().min(1),
    path: z.array(z.enum(['first', 'second'])),
    direction: z.enum(['horizontal', 'vertical']),
    containerSize: z.number().finite().nullable()
  })
  .strict();

export type LayoutRendererInvariant = z.infer<
  typeof layoutRendererInvariantRequestSchema
>;

export const layoutRendererInvariantResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true)
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: z.enum(['INVALID_REQUEST', 'INTERNAL_ERROR']),
            message: z.string().min(1)
          })
          .strict()
      })
      .strict()
  ]);

export type LayoutRendererInvariantResult = z.infer<
  typeof layoutRendererInvariantResultSchema
>;

export interface LayoutApi {
  split(request: LayoutSplitRequest): Promise<LayoutMutationResult>;
  splitCreate(
    request: LayoutSplitCreateRequest
  ): Promise<LayoutSplitCreateResult>;
  closePane(request: LayoutClosePaneRequest): Promise<LayoutMutationResult>;
  setActive(request: LayoutSetActiveRequest): Promise<LayoutMutationResult>;
  setRatio(request: LayoutSetRatioRequest): Promise<LayoutMutationResult>;
  assignPane(request: LayoutAssignPaneRequest): Promise<LayoutMutationResult>;
  reportRendererInvariant(
    request: LayoutRendererInvariant
  ): Promise<LayoutRendererInvariantResult>;
}
