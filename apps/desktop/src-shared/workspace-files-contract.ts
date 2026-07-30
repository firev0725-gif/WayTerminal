import { z } from 'zod';

export const workspaceFilesChannels = {
  listDirectory: 'workspaceFiles:listDirectory',
  openFile: 'workspaceFiles:openFile'
} as const;

const workspaceRelativePathSchema = z
  .string()
  .max(4_096)
  .refine((value) => !value.includes('\0'), {
    message: 'Workspace-relative paths cannot contain null bytes'
  });

export const workspaceFilesListRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    relativePath: workspaceRelativePathSchema
  })
  .strict();

export type WorkspaceFilesListRequest = z.infer<
  typeof workspaceFilesListRequestSchema
>;

export const workspaceFileEntrySchema = z
  .object({
    name: z.string().min(1),
    relativePath: z.string().min(1),
    kind: z.enum(['file', 'directory']),
    isSymbolicLink: z.boolean()
  })
  .strict();

export type WorkspaceFileEntry = z.infer<
  typeof workspaceFileEntrySchema
>;

export const workspaceFilesListValueSchema = z
  .object({
    workspaceId: z.uuid(),
    directory: workspaceRelativePathSchema,
    entries: z.array(workspaceFileEntrySchema)
  })
  .strict();

export const workspaceFilesErrorCodes = [
  'INVALID_REQUEST',
  'UNKNOWN_WORKSPACE',
  'WORKSPACE_ROOT_UNAVAILABLE',
  'PATH_NOT_FOUND',
  'PATH_OUTSIDE_WORKSPACE',
  'PATH_NOT_DIRECTORY',
  'PATH_NOT_FILE',
  'UNSUPPORTED_ENTRY_TYPE',
  'ACCESS_DENIED',
  'OPEN_FAILED',
  'INTERNAL_ERROR'
] as const;

export type WorkspaceFilesErrorCode =
  (typeof workspaceFilesErrorCodes)[number];

const workspaceFilesErrorSchema = z
  .object({
    code: z.enum(workspaceFilesErrorCodes),
    message: z.string().min(1)
  })
  .strict();

export const workspaceFilesListResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: workspaceFilesListValueSchema
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: workspaceFilesErrorSchema
      })
      .strict()
  ]);

export type WorkspaceFilesListResult = z.infer<
  typeof workspaceFilesListResultSchema
>;

export const workspaceFilesOpenRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    relativePath: workspaceRelativePathSchema.refine(
      (value) => value.length > 0,
      {
        message: 'A file path is required'
      }
    )
  })
  .strict();

export type WorkspaceFilesOpenRequest = z.infer<
  typeof workspaceFilesOpenRequestSchema
>;

export const workspaceFilesOpenResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true)
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: workspaceFilesErrorSchema
      })
      .strict()
  ]);

export type WorkspaceFilesOpenResult = z.infer<
  typeof workspaceFilesOpenResultSchema
>;

export interface WorkspaceFilesApi {
  listDirectory(
    request: WorkspaceFilesListRequest
  ): Promise<WorkspaceFilesListResult>;
  openFile(
    request: WorkspaceFilesOpenRequest
  ): Promise<WorkspaceFilesOpenResult>;
}
