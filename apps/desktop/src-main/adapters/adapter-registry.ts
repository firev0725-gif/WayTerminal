import {
  adapterProbeFailureReasonSchema,
  type AdapterCapabilities,
  type AdapterProbeFailureReason,
  type AgentKind
} from '../../src-shared/adapter-contract';
import type { StructuredLogSink } from '../observability/structured-logger';

import { ADAPTER_CONTRACT_VERSION, type AgentAdapter } from './agent-adapter';

/** Summary of one registered Adapter, as reported by `list()`. */
export interface RegisteredAdapter {
  readonly agentKind: AgentKind;
  readonly contractVersion: number;
}

/** Discriminated outcome of probing one Adapter's compatibility. */
export type AdapterProbeResult =
  | {
      readonly ok: true;
      readonly agentKind: AgentKind;
      readonly adapterVersion: string;
      readonly contractVersion: number;
      readonly capabilities: AdapterCapabilities;
    }
  | {
      readonly ok: false;
      readonly agentKind: AgentKind;
      readonly reason: AdapterProbeFailureReason;
      readonly detail: string | null;
    };

/**
 * Main-owned catalog mapping `agentKind → AgentAdapter`. One catalog shared
 * by every first-class Adapter; duplicate kinds can never be silently
 * shadowed because registration throws.
 */
export class AdapterRegistry {
  readonly #adapters = new Map<AgentKind, AgentAdapter>();
  readonly #logSink: StructuredLogSink;

  constructor(logSink: StructuredLogSink) {
    this.#logSink = logSink;
  }

  register(adapter: AgentAdapter): void {
    if (this.#adapters.has(adapter.agentKind)) {
      throw new Error(
        `AdapterRegistry: agent kind '${adapter.agentKind}' is already registered`
      );
    }
    this.#adapters.set(adapter.agentKind, adapter);
  }

  get(agentKind: AgentKind): AgentAdapter | undefined {
    return this.#adapters.get(agentKind);
  }

  list(): readonly RegisteredAdapter[] {
    return [...this.#adapters.values()].map((adapter) => ({
      agentKind: adapter.agentKind,
      contractVersion: adapter.contractVersion
    }));
  }

  /**
   * Runs the Adapter's version detection and the contract-compatibility
   * check, returning a discriminated result. Capability absence is never an
   * integration failure here: `compatible` carries the declared
   * capabilities verbatim, whatever they are.
   */
  async probe(agentKind: AgentKind): Promise<AdapterProbeResult> {
    const adapter = this.#adapters.get(agentKind);
    if (adapter === undefined) {
      throw new Error(
        `AdapterRegistry: no Adapter registered for agent kind '${agentKind}'`
      );
    }

    let detected;
    try {
      detected = await adapter.detectVersion();
    } catch (cause) {
      detected = {
        status: 'detection_failed' as const,
        detail: cause instanceof Error ? cause.message : String(cause)
      };
    }

    let result: AdapterProbeResult;
    if (detected.status === 'not_installed') {
      result = {
        ok: false,
        agentKind,
        reason: adapterProbeFailureReasonSchema.enum.not_installed,
        detail: null
      };
    } else if (detected.status === 'detection_failed') {
      result = {
        ok: false,
        agentKind,
        reason: adapterProbeFailureReasonSchema.enum.version_detection_failed,
        detail: detected.detail
      };
    } else if (adapter.contractVersion !== ADAPTER_CONTRACT_VERSION) {
      result = {
        ok: false,
        agentKind,
        reason: adapterProbeFailureReasonSchema.enum.contract_version_mismatch,
        detail: `adapter speaks contract ${adapter.contractVersion}, host speaks ${ADAPTER_CONTRACT_VERSION}`
      };
    } else {
      // `capabilities()` is Adapter code like any other and may throw. A
      // probe that cannot complete is a typed probe failure, not a rejected
      // promise: callers decide what an unprobeable Adapter means, and they
      // cannot do that if `probe` escapes instead of answering.
      let capabilities: AdapterCapabilities | undefined;
      let capabilitiesFailure: string | undefined;
      try {
        capabilities = adapter.capabilities();
      } catch (cause) {
        capabilitiesFailure =
          cause instanceof Error ? cause.message : String(cause);
      }
      result =
        capabilities === undefined
          ? {
              ok: false,
              agentKind,
              reason:
                adapterProbeFailureReasonSchema.enum.version_detection_failed,
              detail: `adapter failed to declare capabilities: ${capabilitiesFailure ?? 'unknown error'}`
            }
          : {
              ok: true,
              agentKind,
              adapterVersion: detected.version,
              contractVersion: adapter.contractVersion,
              capabilities
            };
    }

    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: result.ok ? 'info' : 'warn',
      component: 'adapter-registry',
      event: 'agent.adapter.probed',
      runId: undefined,
      durationMs: undefined,
      context: {
        agentKind,
        // Preserve the probed version even when the contract mismatch fails
        // the probe: the trace must identify the incompatible installation.
        adapterVersion: detected.status === 'installed' ? detected.version : null,
        contractVersion: adapter.contractVersion,
        compatible: result.ok,
        reason: result.ok ? null : result.reason
      },
      error: undefined
    });
    return result;
  }
}
