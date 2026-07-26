import { z } from 'zod';

export const uiChannels = {
  applyTheme: 'ui:apply-theme'
} as const;

export const appThemeSchema = z.enum(['light', 'dark']);

export type AppTheme = z.infer<typeof appThemeSchema>;

export const uiApplyThemeRequestSchema = z
  .object({
    theme: appThemeSchema
  })
  .strict();

export type UiApplyThemeRequest = z.infer<typeof uiApplyThemeRequestSchema>;

export const uiErrorCodes = [
  'INVALID_REQUEST',
  'WINDOW_UNAVAILABLE',
  'INTERNAL_ERROR'
] as const;

export type UiErrorCode = (typeof uiErrorCodes)[number];

export const uiErrorSchema = z
  .object({
    code: z.enum(uiErrorCodes),
    message: z.string().min(1)
  })
  .strict();

export const uiApplyThemeResultSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({ ok: z.literal(false), error: uiErrorSchema })
    .strict()
]);

export type UiApplyThemeResult = z.infer<typeof uiApplyThemeResultSchema>;

export interface UiApi {
  applyTheme(request: UiApplyThemeRequest): Promise<UiApplyThemeResult>;
}
