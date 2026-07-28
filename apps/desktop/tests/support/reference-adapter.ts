import type {
  AdapterCapabilities,
  AgentKind
} from '../../src-shared/adapter-contract';
import {
  ADAPTER_CONTRACT_VERSION,
  type AdapterEventSink,
  type AdapterLaunchInput,
  type AdapterVersionProbe,
  type AgentAdapter,
  type AgentObservation,
  type ObservedAgentLaunch,
  type PreparedAgentLaunch
} from '../../src-main/adapters/agent-adapter';

export interface ReferenceAdapterOptions {
  readonly agentKind?: AgentKind;
  readonly contractVersion?: number;
  readonly versionProbe?: AdapterVersionProbe;
  readonly capabilities?: AdapterCapabilities;
  readonly authToken?: string;
  readonly bridgePort?: number;
}

export interface ReferenceObservationRecord {
  readonly launch: ObservedAgentLaunch;
  readonly sink: AdapterEventSink;
}

/**
 * Test-only Agent Adapter with controllable version, capabilities, and
 * scripted bridge output. It lives in the test tree and never registers in
 * production composition.
 */
export class ReferenceAdapter implements AgentAdapter {
  readonly agentKind: AgentKind;
  readonly contractVersion: number;

  readonly #versionProbe: AdapterVersionProbe;
  readonly #capabilities: AdapterCapabilities;
  readonly #authToken: string;
  readonly #bridgePort: number;

  readonly prepareLaunchCalls: AdapterLaunchInput[] = [];
  readonly observations: ReferenceObservationRecord[] = [];
  disposeCount = 0;

  #sink: AdapterEventSink | null = null;

  constructor(options: ReferenceAdapterOptions = {}) {
    this.agentKind = options.agentKind ?? 'grok';
    this.contractVersion = options.contractVersion ?? ADAPTER_CONTRACT_VERSION;
    this.#versionProbe = options.versionProbe ?? {
      status: 'installed',
      version: '1.0.0-test'
    };
    this.#capabilities = options.capabilities ?? {
      activity: true,
      attention: { approval: true, input: true }
    };
    this.#authToken = options.authToken ?? 'test-auth-token';
    this.#bridgePort = options.bridgePort ?? 0;
  }

  detectVersion(): Promise<AdapterVersionProbe> {
    return Promise.resolve(this.#versionProbe);
  }

  capabilities(): AdapterCapabilities {
    return this.#capabilities;
  }

  prepareLaunch(input: AdapterLaunchInput): Promise<PreparedAgentLaunch> {
    this.prepareLaunchCalls.push(input);
    return Promise.resolve({
      command: input.command,
      args: input.args,
      env: input.env,
      cwd: input.cwd,
      bridge: {
        port: this.#bridgePort,
        authToken: this.#authToken,
        runId: input.runId
      }
    });
  }

  observe(
    launch: ObservedAgentLaunch,
    sink: AdapterEventSink
  ): Promise<AgentObservation> {
    this.observations.push({ launch, sink });
    this.#sink = sink;
    return Promise.resolve({
      runId: launch.bridge.runId,
      dispose: () => {
        this.disposeCount += 1;
        return Promise.resolve();
      }
    });
  }

  /** Script entry: push one raw bridge event into the captured sink. */
  emit(raw: unknown): void {
    if (this.#sink === null) {
      throw new Error('ReferenceAdapter: no observation is active');
    }
    this.#sink.submit(raw);
  }
}
