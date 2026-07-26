import {
  uiApplyThemeRequestSchema,
  uiApplyThemeResultSchema,
  uiChannels,
  type UiApi
} from '../src-shared/ui-contract';

import type { IpcRendererBoundary } from './terminal-api';

export function createUiApi(ipcRenderer: IpcRendererBoundary): UiApi {
  return {
    async applyTheme(request) {
      const payload = uiApplyThemeRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        uiChannels.applyTheme,
        payload
      );
      return uiApplyThemeResultSchema.parse(response);
    }
  };
}
