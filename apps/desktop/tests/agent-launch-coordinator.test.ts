import { describe, expect, test, vi } from 'vitest';

import { AgentLaunchCoordinator } from '../src-main/agent-status/agent-launch-coordinator';
import { AgentStatusModel } from '../src-main/agent-status/agent-status-model';
import { AdapterRegistry } from '../src-main/adapters/adapter-registry';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

import type { AgentKind } from '../src-shared/adapter-contract';

import { ReferenceAdapter } from './support/reference-adapter';

const SESSION_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
const WORKSPACE_ID = '7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
const RUN_ID = '2f8f9b1e-4a1f-4c2a-9d4e-6b7c8a9d0e1f';
const AUTH_TOKEN = 'per-run-secret-token';

function harness(
  adapter?: ReferenceAdapter,
  disposeTimeoutMs?: number
) {
  const entries: StructuredLogEntry[] = [];
  const sink = {
    write(entry: StructuredLogEntry) {
      entries.push(entry);
    }
  };
  const registry = new AdapterRegistry(sink);
  if (adapter !== undefined) {
    registry.register(adapter);
  }
  const model = new AgentStatusModel(sink);
  const coordinator = new AgentLaunchCoordinator(
    registry,
    model,
    sink,
    disposeTimeoutMs
  );
  return { coordinator, model, entries };
}

function startInput(agentKind: AgentKind | null) {
  return {
    sessionId: SESSION_ID,
    runId: RUN_ID,
    workspaceId: WORKSPACE_ID,
    workspaceRoot: 'C:\\workspace',
    agentKind,
    launch: {
      executablePath: 'pwsh.exe',
      args: ['-NoLogo'],
      cwd: 'C:\\workspace',
      env: { TERM: 'xterm-256color' }
    }
  };
}

function bridgeTerminalEntries(entries: readonly StructuredLogEntry[]) {
  return entries.filter(
    (entry) =>
      entry.event === 'agent.bridge.closed' ||
      entry.event === 'agent.bridge.failed'
  );
}

describe('AgentLaunchCoordinator', () => {
  test('an unobserved Session leaves the launch untouched', async () => {
    const { coordinator, model } = harness();

    const replacement = await coordinator.runStarting(startInput(null));

    expect(replacement).toBeNull();
    // The Session still gets a Snapshot, so the read model knows this Run
    // carries no Agent facts.
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: null,
      capabilities: null,
      activity: 'unknown',
      integrationHealth: 'healthy'
    });
  });

  test('an omitted hint never enables observation, even with an Adapter registered', async () => {
    const adapter = new ReferenceAdapter({ agentKind: 'grok' });
    const { coordinator, model } = harness(adapter);

    // The contract makes the request hint the selector; a Session whose
    // persisted agentType is 'grok' is still unobserved without one.
    const replacement = await coordinator.runStarting(startInput(null));

    expect(replacement).toBeNull();
    expect(adapter.prepareLaunchCalls).toEqual([]);
    expect(model.snapshot(SESSION_ID)?.agentKind).toBeNull();
  });

  test('an observed Run flows prepareLaunch then observe, and its events reach the model', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: AUTH_TOKEN,
      versionProbe: { status: 'installed', version: '1.4.0' }
    });
    const { coordinator, model, entries } = harness(adapter);

    const replacement = await coordinator.runStarting(startInput('grok'));

    // prepareLaunch saw the resolved launch, frozen.
    expect(adapter.prepareLaunchCalls).toHaveLength(1);
    expect(adapter.prepareLaunchCalls[0]).toMatchObject({
      command: 'pwsh.exe',
      args: ['-NoLogo'],
      runId: RUN_ID
    });
    expect(Object.isFrozen(adapter.prepareLaunchCalls[0])).toBe(true);
    expect(replacement).toMatchObject({ executablePath: 'pwsh.exe' });
    expect(adapter.observations).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.opened')
    ).toHaveLength(1);

    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'grok',
      source: { adapterVersion: '1.4.0', contractVersion: 1 },
      activity: 'unknown'
    });

    // End to end: a scripted bridge event crosses the pipeline into state.
    adapter.emit({
      authToken: AUTH_TOKEN,
      event: {
        eventId: 'event-0',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: 'agent-session-1',
        sequence: 0,
        occurredAt: '2026-07-29T06:00:00.000Z',
        payload: { type: 'activity', activity: 'working' }
      }
    });

    expect(model.snapshot(SESSION_ID)).toMatchObject({
      activity: 'working',
      lastEvent: { eventId: 'event-0', kind: 'activity' }
    });
  });

  test('a failed probe keeps the requested Agent identity and names the failure', async () => {
    const { coordinator, model } = harness(
      new ReferenceAdapter({
        agentKind: 'grok',
        versionProbe: { status: 'not_installed' }
      })
    );

    const replacement = await coordinator.runStarting(startInput('grok'));

    // A probe failure is an integration fact, not a launch failure.
    expect(replacement).toBeNull();
    // But it is not "unobserved" either: this Run asked for an Agent and did
    // not get one, and a plain shell that never asked must not look the same.
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'grok',
      capabilities: null,
      activity: 'unknown',
      integrationHealth: 'unavailable',
      degradation: { reason: 'not_installed' }
    });
  });

  test('each typed probe failure reaches Integration Health intact', async () => {
    const cases = [
      [{ status: 'not_installed' as const }, 'not_installed'],
      [
        { status: 'detection_failed' as const, detail: 'exit 1' },
        'version_detection_failed'
      ]
    ] as const;

    for (const [versionProbe, reason] of cases) {
      const { coordinator, model } = harness(
        new ReferenceAdapter({ agentKind: 'grok', versionProbe })
      );
      await coordinator.runStarting(startInput('grok'));
      expect(model.snapshot(SESSION_ID)?.degradation?.reason, reason).toBe(
        reason
      );
    }

    // A contract mismatch is a probe failure too, not a pipeline one here.
    const { coordinator, model } = harness(
      new ReferenceAdapter({ agentKind: 'grok', contractVersion: 99 })
    );
    await coordinator.runStarting(startInput('grok'));
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'grok',
      integrationHealth: 'unavailable',
      degradation: { reason: 'contract_version_mismatch' }
    });
  });

  test('a failing prepareLaunch publishes the failure instead of leaving status absent', async () => {
    class UnpreparableAdapter extends ReferenceAdapter {
      override prepareLaunch(): Promise<never> {
        return Promise.reject(new Error('receiver could not be created'));
      }
    }
    const { coordinator, model } = harness(
      new UnpreparableAdapter({ agentKind: 'grok' })
    );

    const replacement = await coordinator.runStarting(startInput('grok'));

    expect(replacement).toBeNull();
    // Without this the Session would show no Agent Status at all while the
    // base PTY ran on.
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'grok',
      integrationHealth: 'unavailable',
      degradation: {
        reason: 'adapter_launch_failed',
        detail: 'the Adapter could not prepare the launch'
      }
    });
  });

  test('an explicitly requested Adapter that is not registered is reported, not hidden', async () => {
    // Registry has an Adapter, but not for the kind the request asked for.
    const { coordinator, model } = harness(
      new ReferenceAdapter({ agentKind: 'grok' })
    );

    const replacement = await coordinator.runStarting(startInput('codex'));

    expect(replacement).toBeNull();
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'codex',
      capabilities: null,
      integrationHealth: 'unavailable',
      degradation: { reason: 'not_installed' }
    });
  });

  test('a bridge that fails to open never leaves a healthy observed binding', async () => {
    class UnopenableAdapter extends ReferenceAdapter {
      override observe(
        launch: Parameters<ReferenceAdapter['observe']>[0],
        sink: Parameters<ReferenceAdapter['observe']>[1]
      ): Promise<never> {
        // Retain the sink first, exactly as a real Adapter that installs a
        // listener and then fails a later setup step would.
        this.retainedSink = sink;
        void launch;
        return Promise.reject(new Error('loopback bind failed'));
      }

      retainedSink: Parameters<ReferenceAdapter['observe']>[1] | null = null;
    }
    const adapter = new UnopenableAdapter({ agentKind: 'grok' });
    const { coordinator, model, entries } = harness(adapter);

    const replacement = await coordinator.runStarting(startInput('grok'));

    // The prepared launch points at a bridge that is not listening, so the
    // Run starts on the untouched original launch.
    expect(replacement).toBeNull();

    // The retained producer must not be able to overwrite the failure while
    // the fallback PTY runs with no observation at all.
    adapter.retainedSink?.submit({
      authToken: 'test-auth-token',
      event: {
        eventId: 'event-0',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: 'agent-session-1',
        sequence: 0,
        occurredAt: '2026-07-29T07:00:00.000Z',
        payload: { type: 'health', health: 'healthy' }
      }
    });

    const snapshot = model.snapshot(SESSION_ID);
    // The Session keeps its Agent identity — an Adapter is installed and
    // compatible, only the bridge failed — but must not claim health it
    // does not have.
    expect(snapshot).toMatchObject({
      agentKind: 'grok',
      activity: 'unknown',
      attention: 'unknown',
      integrationHealth: 'unavailable',
      degradation: {
        reason: 'bridge_disconnected',
        detail: 'the Agent Observation Bridge could not be opened'
      }
    });
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.opened')
    ).toHaveLength(0);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(0);
    expect(bridgeTerminalEntries(entries)).toHaveLength(1);
    expect(bridgeTerminalEntries(entries)[0]).toMatchObject({
      component: 'adapter-event-pipeline',
      context: {
        sessionId: SESSION_ID,
        agentKind: 'grok',
        adapterVersion: '1.0.0-test',
        reason: 'observe_failed'
      }
    });
  });

  test('run teardown disposes the observation exactly once and is idempotent', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: AUTH_TOKEN
    });
    const { coordinator, model, entries } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));

    const finishing = coordinator.runFinished({
      sessionId: SESSION_ID,
      runId: RUN_ID
    });
    const repeated = coordinator.runFinished({
      sessionId: SESSION_ID,
      runId: RUN_ID
    });
    expect(repeated).toBe(finishing);
    // The terminal record describes the disposal outcome, so a clean close
    // cannot be emitted before the disposal Promise settles successfully.
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(0);
    await finishing;

    expect(adapter.disposeCount).toBe(1);
    expect(model.snapshot(SESSION_ID)?.runId).toBeNull();
    // Clean teardown is distinguishable from bridge failure in the log.
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toHaveLength(0);
  });

  test('a repeated teardown notification is not reported as a wiring mismatch', async () => {
    // The runtime finishes the seam from both the exit callback and the
    // start-rollback path, and a real stop waits for that exit callback — so
    // two notifications are routine, and must not fake the
    // `agent.status.ignored` signal that means the wiring disagrees.
    const { coordinator, entries } = harness();
    await coordinator.runStarting(startInput(null));

    await Promise.all([
      coordinator.runFinished({
        sessionId: SESSION_ID,
        runId: RUN_ID
      }),
      coordinator.runFinished({
        sessionId: SESSION_ID,
        runId: RUN_ID
      })
    ]);

    expect(
      entries.filter((entry) => entry.event === 'agent.status.ignored')
    ).toEqual([]);
  });

  test('a synchronously throwing dispose is reported, not rethrown', async () => {
    class SyncThrowingAdapter extends ReferenceAdapter {
      retainedSink: Parameters<ReferenceAdapter['observe']>[1] | null = null;

      override observe(
        launch: Parameters<ReferenceAdapter['observe']>[0],
        sink: Parameters<ReferenceAdapter['observe']>[1]
      ): ReturnType<ReferenceAdapter['observe']> {
        this.retainedSink = sink;
        return Promise.resolve({
          runId: launch.bridge.runId,
          // Declared async, but throws before ever returning a Promise.
          dispose: (): Promise<void> => {
            throw new Error('teardown exploded synchronously');
          }
        });
      }
    }
    const adapter = new SyncThrowingAdapter({ agentKind: 'grok' });
    const { coordinator, entries } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));

    await expect(
      coordinator.runFinished({
        sessionId: SESSION_ID,
        runId: RUN_ID
      })
    ).resolves.toBeUndefined();

    expect(
      entries.filter(
        (entry) =>
          entry.event === 'agent.bridge.failed' &&
          entry.context.reason === 'dispose_failed'
      )
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(0);
    expect(bridgeTerminalEntries(entries)).toHaveLength(1);
    expect(bridgeTerminalEntries(entries)[0]).toMatchObject({
      component: 'adapter-event-pipeline',
      context: {
        sessionId: SESSION_ID,
        agentKind: 'grok',
        adapterVersion: '1.0.0-test',
        reason: 'dispose_failed'
      }
    });

    adapter.retainedSink?.submit({
      authToken: 'test-auth-token',
      event: {
        eventId: 'event-after-sync-failure',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: 'agent-session-1',
        sequence: 0,
        occurredAt: '2026-07-29T07:30:00.000Z',
        payload: { type: 'activity', activity: 'working' }
      }
    });
    expect(
      entries.filter(
        (entry) =>
          entry.event === 'agent.event.rejected' &&
          entry.context.reason === 'pipeline_closed'
      )
    ).toHaveLength(1);
  });

  test('an asynchronously rejected dispose records only failure and seals the pipeline', async () => {
    class AsyncRejectingAdapter extends ReferenceAdapter {
      retainedSink: Parameters<ReferenceAdapter['observe']>[1] | null = null;

      override observe(
        launch: Parameters<ReferenceAdapter['observe']>[0],
        sink: Parameters<ReferenceAdapter['observe']>[1]
      ): ReturnType<ReferenceAdapter['observe']> {
        this.retainedSink = sink;
        return Promise.resolve({
          runId: launch.bridge.runId,
          dispose: () => Promise.reject(new Error('async teardown failed'))
        });
      }
    }
    const adapter = new AsyncRejectingAdapter({ agentKind: 'grok' });
    const { coordinator, entries } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));

    await coordinator.runFinished({
      sessionId: SESSION_ID,
      runId: RUN_ID
    });

    expect(
      entries.filter(
        (entry) =>
          entry.event === 'agent.bridge.failed' &&
          entry.context.reason === 'dispose_failed'
      )
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(0);
    expect(bridgeTerminalEntries(entries)).toHaveLength(1);
    expect(bridgeTerminalEntries(entries)[0]).toMatchObject({
      component: 'adapter-event-pipeline',
      context: {
        sessionId: SESSION_ID,
        agentKind: 'grok',
        adapterVersion: '1.0.0-test',
        reason: 'dispose_failed'
      }
    });

    adapter.retainedSink?.submit({
      authToken: 'test-auth-token',
      event: {
        eventId: 'event-after-async-failure',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: 'agent-session-1',
        sequence: 0,
        occurredAt: '2026-07-29T07:31:00.000Z',
        payload: { type: 'activity', activity: 'working' }
      }
    });
    expect(
      entries.filter(
        (entry) =>
          entry.event === 'agent.event.rejected' &&
          entry.context.reason === 'pipeline_closed'
      )
    ).toHaveLength(1);
  });

  test('a never-settling dispose is bounded and records one terminal failure', async () => {
    vi.useFakeTimers();
    try {
      class HangingAdapter extends ReferenceAdapter {
        override observe(
          launch: Parameters<ReferenceAdapter['observe']>[0],
          sink: Parameters<ReferenceAdapter['observe']>[1]
        ): ReturnType<ReferenceAdapter['observe']> {
          void sink;
          return Promise.resolve({
            runId: launch.bridge.runId,
            dispose: () => new Promise<void>(() => undefined)
          });
        }
      }
      const { coordinator, entries } = harness(
        new HangingAdapter({ agentKind: 'grok' }),
        25
      );
      await coordinator.runStarting(startInput('grok'));

      const finishing = coordinator.runFinished({
        sessionId: SESSION_ID,
        runId: RUN_ID
      });

      expect(finishing).toBeInstanceOf(Promise);
      await vi.advanceTimersByTimeAsync(25);
      await finishing;

      expect(bridgeTerminalEntries(entries)).toEqual([
        expect.objectContaining({
          component: 'adapter-event-pipeline',
          context: expect.objectContaining({
            reason: 'dispose_failed'
          }),
          error: expect.objectContaining({
            message: expect.stringContaining('25ms')
          })
        })
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('an Adapter that breaks the probe still reports an establishment failure', async () => {
    class UnprobeableAdapter extends ReferenceAdapter {
      override capabilities(): never {
        throw new Error('capabilities exploded');
      }
    }
    const { coordinator, model } = harness(
      new UnprobeableAdapter({ agentKind: 'grok' })
    );

    const replacement = await coordinator.runStarting(startInput('grok'));

    expect(replacement).toBeNull();
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: 'grok',
      integrationHealth: 'unavailable',
      degradation: { reason: 'version_detection_failed' }
    });
  });

  test('bridge events after teardown cannot move a Session out of run_ended', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: AUTH_TOKEN
    });
    const { coordinator, model } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));
    await coordinator.runFinished({
      sessionId: SESSION_ID,
      runId: RUN_ID
    });

    adapter.emit({
      authToken: AUTH_TOKEN,
      event: {
        eventId: 'event-late',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: 'agent-session-1',
        sequence: 0,
        occurredAt: '2026-07-29T06:00:01.000Z',
        payload: { type: 'activity', activity: 'working' }
      }
    });

    expect(model.snapshot(SESSION_ID)).toMatchObject({
      runId: null,
      activity: 'unknown'
    });
  });
});
