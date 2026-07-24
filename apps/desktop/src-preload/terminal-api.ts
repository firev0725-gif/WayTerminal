import {
  terminalChannels,
  terminalDataEventSchema,
  terminalEmptyResultSchema,
  terminalExitEventSchema,
  terminalListShellProfilesRequestSchema,
  terminalListShellProfilesResultSchema,
  terminalResizeRequestSchema,
  terminalStartRequestSchema,
  terminalStartResultSchema,
  terminalStopRequestSchema,
  terminalWriteRequestSchema,
  type TerminalApi
} from '../src-shared/terminal-contract';

export type IpcRendererListener = (
  event: unknown,
  payload: unknown
) => void;

export interface IpcRendererBoundary {
  invoke(channel: string, payload: unknown): Promise<unknown>;
  on(channel: string, listener: IpcRendererListener): void;
  removeListener(channel: string, listener: IpcRendererListener): void;
}

export function createTerminalApi(
  ipcRenderer: IpcRendererBoundary
): TerminalApi {
  return {
    async start(request) {
      const payload = terminalStartRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        terminalChannels.start,
        payload
      );
      return terminalStartResultSchema.parse(response);
    },

    async write(request) {
      const payload = terminalWriteRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        terminalChannels.write,
        payload
      );
      return terminalEmptyResultSchema.parse(response);
    },

    async resize(request) {
      const payload = terminalResizeRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        terminalChannels.resize,
        payload
      );
      return terminalEmptyResultSchema.parse(response);
    },

    async stop(request) {
      const payload = terminalStopRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        terminalChannels.stop,
        payload
      );
      return terminalEmptyResultSchema.parse(response);
    },

    async listShellProfiles(request = {}) {
      const payload = terminalListShellProfilesRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        terminalChannels.listShellProfiles,
        payload
      );
      return terminalListShellProfilesResultSchema.parse(response);
    },

    onData(listener) {
      const ipcListener: IpcRendererListener = (_event, payload) => {
        listener(terminalDataEventSchema.parse(payload));
      };
      ipcRenderer.on(terminalChannels.data, ipcListener);

      return () => {
        ipcRenderer.removeListener(terminalChannels.data, ipcListener);
      };
    },

    onExit(listener) {
      const ipcListener: IpcRendererListener = (_event, payload) => {
        listener(terminalExitEventSchema.parse(payload));
      };
      ipcRenderer.on(terminalChannels.exit, ipcListener);

      return () => {
        ipcRenderer.removeListener(terminalChannels.exit, ipcListener);
      };
    }
  };
}
