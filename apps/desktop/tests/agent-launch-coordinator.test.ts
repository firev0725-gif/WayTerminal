import { describe, expect, test } from 'vitest';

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

function harness(adapter?: ReferenceAdapter) {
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
  const coordinator = new AgentLaunchCoordinator(registry, model, sink);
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

  test('a failed probe leaves the Run unobserved rather than failing the launch', async () => {
    const { coordinator, model } = harness(
      new ReferenceAdapter({
        agentKind: 'grok',
        versionProbe: { status: 'not_installed' }
      })
    );

    const replacement = await coordinator.runStarting(startInput('grok'));

    // A probe failure is an integration fact, not a launch failure.
    expect(replacement).toBeNull();
    expect(model.snapshot(SESSION_ID)).toMatchObject({
      agentKind: null,
      integrationHealth: 'healthy'
    });
  });

  test('a bridge that fails to open never leaves a healthy observed binding', async () => {
    class UnopenableAdapter extends ReferenceAdapter {
      override observe(): Promise<never> {
        return Promise.reject(new Error('loopback bind failed'));
      }
    }
    const { coordinator, model, entries } = harness(
      new UnopenableAdapter({ agentKind: 'grok' })
    );

    const replacement = await coordinator.runStarting(startInput('grok'));

    // The prepared launch points at a bridge that is not listening, so the
    // Run starts on the untouched original launch.
    expect(replacement).toBeNull();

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
  });

  test('run teardown disposes the observation exactly once and is idempotent', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: AUTH_TOKEN
    });
    const { coordinator, model, entries } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));

    coordinator.runFinished({ sessionId: SESSION_ID, runId: RUN_ID });
    coordinator.runFinished({ sessionId: SESSION_ID, runId: RUN_ID });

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

  test('bridge events after teardown cannot move a Session out of run_ended', async () => {
    const adapter = new ReferenceAdapter({
      agentKind: 'grok',
      authToken: AUTH_TOKEN
    });
    const { coordinator, model } = harness(adapter);
    await coordinator.runStarting(startInput('grok'));
    coordinator.runFinished({ sessionId: SESSION_ID, runId: RUN_ID });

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
