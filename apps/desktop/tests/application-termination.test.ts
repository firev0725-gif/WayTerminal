import { describe, expect, test, vi } from 'vitest';

import {
  SUCCESSFUL_EXIT_CODE,
  terminateApplication
} from '../src-main/lifecycle/application-termination';

describe('terminateApplication', () => {
  test('forces the Node-backed Electron main process to exit successfully after coordinated teardown', () => {
    const processExit = vi.fn();

    terminateApplication({ reallyExit: processExit });

    expect(processExit).toHaveBeenCalledExactlyOnceWith(
      SUCCESSFUL_EXIT_CODE
    );
  });
});
