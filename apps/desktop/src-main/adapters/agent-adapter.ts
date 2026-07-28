import type {
  AdapterCapabilities,
  AgentKind
} from '../../src-shared/adapter-contract';

/**
 * The Adapter contract version WayTerminal speaks. An Adapter declaring any
 * other version is `contract_version_mismatch` at probe time and its events
 * are rejected at the pipeline's version gate.
 */
export const ADAPTER_CONTRACT_VERSION = 1;

/**
 * The Session's resolved launch, handed to `prepareLaunch`. Immutable by the
 * time an Adapter sees it (see `freezeLaunchInput`): an Adapter can never
 * invisibly rewrite user or project agent configuration because the input is
 * frozen and the returned launch is the only one that may start.
 */
export interface AdapterLaunchInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly workspaceRoot: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/** Per-Run Agent Observation Bridge parameters produced by `prepareLaunch`. */
export interface AdapterBridgeParameters {
  /** Loopback port the bridge listens on; 0 asks the OS for a free port. */
  readonly port: number;
  /** Per-Run random token every bridge event must authenticate with. */
  readonly authToken: string;
  readonly runId: string;
}

/**
 * The launch to actually start, plus the bridge parameters. This is the only
 * launch the Run-lifecycle seam may start for an observed Session.
 */
export interface PreparedAgentLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly bridge: AdapterBridgeParameters;
}

/** The launch that actually started, as handed to `observe`. */
export type ObservedAgentLaunch = PreparedAgentLaunch;

/**
 * The single entry point for bridge output. Adapters submit unknown wire
 * data here; validation happens in the AdapterEventPipeline, never in the
 * Adapter.
 */
export interface AdapterEventSink {
  submit(raw: unknown): void;
}

/**
 * One observation of one Run. `dispose` is idempotent and bounded, and
 * distinguishes clean teardown from bridge failure.
 */
export interface AgentObservation {
  readonly runId: string;
  dispose(): Promise<void>;
}

/** The Adapter's own report of what its version detection found. */
export type AdapterVersionProbe =
  | { readonly status: 'installed'; readonly version: string }
  | { readonly status: 'not_installed' }
  | { readonly status: 'detection_failed'; readonly detail: string };

export interface AgentAdapter {
  readonly agentKind: AgentKind;
  /** Contract schema this Adapter speaks; compared against the host's. */
  readonly contractVersion: number;
  detectVersion(): Promise<AdapterVersionProbe>;
  capabilities(): AdapterCapabilities;
  prepareLaunch(input: AdapterLaunchInput): Promise<PreparedAgentLaunch>;
  observe(
    launch: ObservedAgentLaunch,
    sink: AdapterEventSink
  ): Promise<AgentObservation>;
}

/**
 * Freezes a launch input before an Adapter sees it — the interface-level
 * enforcement that no Adapter can invisibly alter the resolved launch.
 */
export function freezeLaunchInput(input: AdapterLaunchInput): AdapterLaunchInput {
  Object.freeze(input.args);
  Object.freeze(input.env);
  Object.freeze(input);
  return input;
}
