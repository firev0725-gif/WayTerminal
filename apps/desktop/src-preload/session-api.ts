import {
  layoutAssignPaneRequestSchema,
  layoutChannels,
  layoutClosePaneRequestSchema,
  layoutMutationResultSchema,
  layoutRendererInvariantRequestSchema,
  layoutRendererInvariantResultSchema,
  layoutSetActiveRequestSchema,
  layoutSetRatioRequestSchema,
  layoutSplitCreateRequestSchema,
  layoutSplitCreateResultSchema,
  layoutSplitRequestSchema,
  type LayoutApi
} from '../src-shared/layout-contract';
import {
  interactionWorkspaceCatalogResultSchema,
  type InteractionWorkspaceApi
} from '../src-shared/interaction-contract';
import {
  sessionChannels,
  sessionCloseRequestSchema,
  sessionCloseResultSchema,
  sessionCreateRequestSchema,
  sessionCreateResultSchema,
  sessionStartRequestSchema,
  sessionStartResultSchema,
  sessionStopRequestSchema,
  sessionStopResultSchema,
  sessionUpdateShellProfileRequestSchema,
  sessionUpdateShellProfileResultSchema,
  sessionUpdateTerminalAppearanceRequestSchema,
  sessionUpdateTerminalAppearanceResultSchema,
  workspaceChannels,
  workspaceCreateRequestSchema,
  workspaceOpenRequestSchema,
  workspaceRenameRequestSchema,
  workspaceSelectRootResultSchema,
  type SessionApi
} from '../src-shared/persistence-contract';

import type { IpcRendererBoundary } from './terminal-api';

export function createWorkspaceApi(
  ipcRenderer: IpcRendererBoundary
): InteractionWorkspaceApi {
  return {
    async bootstrap() {
      const response = await ipcRenderer.invoke(
        workspaceChannels.bootstrap,
        {}
      );
      return interactionWorkspaceCatalogResultSchema.parse(response);
    },
    async create(request) {
      const payload = workspaceCreateRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        workspaceChannels.create,
        payload
      );
      return interactionWorkspaceCatalogResultSchema.parse(response);
    },
    async rename(request) {
      const payload = workspaceRenameRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        workspaceChannels.rename,
        payload
      );
      return interactionWorkspaceCatalogResultSchema.parse(response);
    },
    async open(request) {
      const payload = workspaceOpenRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        workspaceChannels.open,
        payload
      );
      return interactionWorkspaceCatalogResultSchema.parse(response);
    },
    async selectRoot() {
      const response = await ipcRenderer.invoke(
        workspaceChannels.selectRoot,
        {}
      );
      return workspaceSelectRootResultSchema.parse(response);
    }
  };
}

export function createLayoutApi(ipcRenderer: IpcRendererBoundary): LayoutApi {
  return {
    async split(request) {
      const payload = layoutSplitRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(layoutChannels.split, payload);
      return layoutMutationResultSchema.parse(response);
    },
    async splitCreate(request) {
      const payload = layoutSplitCreateRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.splitCreate,
        payload
      );
      return layoutSplitCreateResultSchema.parse(response);
    },
    async closePane(request) {
      const payload = layoutClosePaneRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.closePane,
        payload
      );
      return layoutMutationResultSchema.parse(response);
    },
    async setActive(request) {
      const payload = layoutSetActiveRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.setActive,
        payload
      );
      return layoutMutationResultSchema.parse(response);
    },
    async setRatio(request) {
      const payload = layoutSetRatioRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.setRatio,
        payload
      );
      return layoutMutationResultSchema.parse(response);
    },
    async assignPane(request) {
      const payload = layoutAssignPaneRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.assignPane,
        payload
      );
      return layoutMutationResultSchema.parse(response);
    },
    async reportRendererInvariant(request) {
      const payload =
        layoutRendererInvariantRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        layoutChannels.reportRendererInvariant,
        payload
      );
      return layoutRendererInvariantResultSchema.parse(response);
    }
  };
}

export function createSessionApi(
  ipcRenderer: IpcRendererBoundary
): SessionApi {
  return {
    async create(request) {
      const payload = sessionCreateRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.create,
        payload
      );
      return sessionCreateResultSchema.parse(response);
    },

    async start(request) {
      const payload = sessionStartRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.start,
        payload
      );
      return sessionStartResultSchema.parse(response);
    },

    async stop(request) {
      const payload = sessionStopRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.stop,
        payload
      );
      return sessionStopResultSchema.parse(response);
    },

    async close(request) {
      const payload = sessionCloseRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.close,
        payload
      );
      return sessionCloseResultSchema.parse(response);
    },

    async updateShellProfile(request) {
      const payload = sessionUpdateShellProfileRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.updateShellProfile,
        payload
      );
      return sessionUpdateShellProfileResultSchema.parse(response);
    },

    async updateTerminalAppearance(request) {
      const payload =
        sessionUpdateTerminalAppearanceRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.updateTerminalAppearance,
        payload
      );
      return sessionUpdateTerminalAppearanceResultSchema.parse(response);
    }
  };
}
