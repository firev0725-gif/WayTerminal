import { describe, expect, test } from 'vitest';

import { AdapterRegistry } from '../src-main/adapters/adapter-registry';
import { freezeLaunchInput } from '../src-main/adapters/agent-adapter';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

import { ReferenceAdapter } from './support/reference-adapter';

function collectLogs() {
  const entries: StructuredLogEntry[] = [];
  return {
    entries,
    sink: {
      write(entry: StructuredLogEntry) {
        entries.push(entry);
      }
    }
  };
}

describe('AdapterRegistry', () => {
  test('register exposes Adapters by kind and lists the registered set', () => {
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    const grok = new ReferenceAdapter({ agentKind: 'grok' });

    registry.register(grok);

    expect(registry.get('grok')).toBe(grok);
    expect(registry.get('codex')).toBeUndefined();
    expect(registry.list()).toEqual([
      { agentKind: 'grok', contractVersion: 1 }
    ]);
  });

  test('duplicate registration of the same kind throws', () => {
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(new ReferenceAdapter({ agentKind: 'grok' }));

    expect(() =>
      registry.register(new ReferenceAdapter({ agentKind: 'grok' }))
    ).toThrow(/already registered/);
    // The original registration is not shadowed.
    expect(registry.list()).toHaveLength(1);
  });

  test('probe reports a compatible Adapter with version and capabilities', async () => {
    const { entries, sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(
      new ReferenceAdapter({
        agentKind: 'grok',
        versionProbe: { status: 'installed', version: '1.4.0' },
        capabilities: {
          activity: true,
          attention: { approval: true, input: false }
        }
      })
    );

    const result = await registry.probe('grok');

    expect(result).toEqual({
      ok: true,
      agentKind: 'grok',
      adapterVersion: '1.4.0',
      contractVersion: 1,
      capabilities: {
        activity: true,
        attention: { approval: true, input: false }
      }
    });
    expect(
      entries.filter((entry) => entry.event === 'agent.adapter.probed')
    ).toEqual([
      expect.objectContaining({
        level: 'info',
        context: {
          agentKind: 'grok',
          adapterVersion: '1.4.0',
          contractVersion: 1,
          compatible: true,
          reason: null
        }
      })
    ]);
  });

  test('probe maps a missing binary to not_installed', async () => {
    const { entries, sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(
      new ReferenceAdapter({
        agentKind: 'pi',
        versionProbe: { status: 'not_installed' }
      })
    );

    const result = await registry.probe('pi');

    expect(result).toEqual({
      ok: false,
      agentKind: 'pi',
      reason: 'not_installed',
      detail: null
    });
    expect(
      entries.filter((entry) => entry.event === 'agent.adapter.probed')
    ).toEqual([
      expect.objectContaining({
        level: 'warn',
        context: {
          agentKind: 'pi',
          adapterVersion: null,
          contractVersion: 1,
          compatible: false,
          reason: 'not_installed'
        }
      })
    ]);
  });

  test('probe maps unparsable detection output to version_detection_failed', async () => {
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(
      new ReferenceAdapter({
        agentKind: 'codex',
        versionProbe: {
          status: 'detection_failed',
          detail: 'version output was not semver'
        }
      })
    );

    await expect(registry.probe('codex')).resolves.toEqual({
      ok: false,
      agentKind: 'codex',
      reason: 'version_detection_failed',
      detail: 'version output was not semver'
    });
  });

  test('probe maps a rejecting detectVersion to version_detection_failed', async () => {
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    const adapter = new ReferenceAdapter({ agentKind: 'opencode' });
    adapter.detectVersion = () =>
      Promise.reject(new Error('spawn timed out'));
    registry.register(adapter);

    await expect(registry.probe('opencode')).resolves.toEqual({
      ok: false,
      agentKind: 'opencode',
      reason: 'version_detection_failed',
      detail: 'spawn timed out'
    });
  });

  test('probe maps a foreign contract version to contract_version_mismatch', async () => {
    const { entries, sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(
      new ReferenceAdapter({
        agentKind: 'grok',
        contractVersion: 99,
        versionProbe: { status: 'installed', version: '2.0.0' }
      })
    );

    const result = await registry.probe('grok');

    expect(result).toEqual({
      ok: false,
      agentKind: 'grok',
      reason: 'contract_version_mismatch',
      detail: 'adapter speaks contract 99, host speaks 1'
    });
    // The probed version survives the failure: the trace must identify the
    // incompatible installation.
    expect(
      entries.filter((entry) => entry.event === 'agent.adapter.probed')
    ).toEqual([
      expect.objectContaining({
        level: 'warn',
        context: {
          agentKind: 'grok',
          adapterVersion: '2.0.0',
          contractVersion: 99,
          compatible: false,
          reason: 'contract_version_mismatch'
        }
      })
    ]);
  });

  test('an Adapter that throws from capabilities is a typed probe failure', async () => {
    // `capabilities()` is Adapter code like any other. A probe that cannot
    // complete must still answer: callers decide what an unprobeable Adapter
    // means, and they cannot if `probe` escapes instead.
    class UnprobeableAdapter extends ReferenceAdapter {
      override capabilities(): never {
        throw new Error('capabilities exploded');
      }
    }
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);
    registry.register(new UnprobeableAdapter({ agentKind: 'grok' }));

    await expect(registry.probe('grok')).resolves.toEqual({
      ok: false,
      agentKind: 'grok',
      reason: 'version_detection_failed',
      detail: 'adapter failed to declare capabilities: capabilities exploded'
    });
  });

  test('probe throws for an unregistered kind', async () => {
    const { sink } = collectLogs();
    const registry = new AdapterRegistry(sink);

    await expect(registry.probe('grok')).rejects.toThrow(
      /no Adapter registered/
    );
  });
});

describe('AgentAdapter launch contract', () => {
  const createResolvedLaunch = () => ({
    sessionId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    workspaceRoot: 'D:\\Work\\WayTerminal',
    command: 'grok',
    args: ['--session-id', 'abc'],
    env: { TERM: 'xterm-256color', GROK_API_KEY: 'redacted' },
    cwd: 'D:\\Work\\WayTerminal'
  });

  test('a frozen launch input cannot be mutated by the Adapter', () => {
    const frozen = freezeLaunchInput(createResolvedLaunch());

    // Deliberately bypass the readonly types to prove the runtime freeze
    // holds even for code that ignores the contract's types.
    const mutableArgs = frozen.args as string[];
    const mutableEnv = frozen.env as Record<string, string>;
    const mutableInput = frozen as { command: string };

    expect(() => {
      mutableArgs.push('--evil');
    }).toThrow(TypeError);
    expect(() => {
      mutableEnv.INJECTED = '1';
    }).toThrow(TypeError);
    expect(() => {
      mutableInput.command = 'cmd.exe';
    }).toThrow(TypeError);

    expect(frozen.args).toEqual(['--session-id', 'abc']);
    expect(frozen.env).toEqual({
      TERM: 'xterm-256color',
      GROK_API_KEY: 'redacted'
    });
    expect(frozen.command).toBe('grok');
  });

  test('prepareLaunch returns the only launch plus per-Run bridge parameters', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: 'run-secret',
      bridgePort: 4731
    });
    const input = freezeLaunchInput(createResolvedLaunch());

    const prepared = await adapter.prepareLaunch(input);

    expect(prepared).toEqual({
      command: 'grok',
      args: ['--session-id', 'abc'],
      env: { TERM: 'xterm-256color', GROK_API_KEY: 'redacted' },
      cwd: 'D:\\Work\\WayTerminal',
      bridge: {
        port: 4731,
        authToken: 'run-secret',
        runId: input.runId
      }
    });
    // The exact frozen input object crossed the seam, unfalsified.
    expect(adapter.prepareLaunchCalls).toEqual([input]);
  });
});
