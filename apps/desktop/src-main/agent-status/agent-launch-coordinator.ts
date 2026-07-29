import type {
  AdapterDegradationReason,
  AgentKind
} from '../../src-shared/adapter-contract';
import { AdapterEventPipeline } from '../adapters/adapter-event-pipeline';
import type { AdapterRegistry } from '../adapters/adapter-registry';
import {
  freezeLaunchInput,
  type AgentObservation
} from '../adapters/agent-adapter';
import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';

import type { AgentStatusModel } from './agent-status-model';

/** A resolved shell launch, in the runtime's own vocabulary. */
export interface AgentRunLaunch {
  readonly executablePath: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
}

export interface AgentRunStartInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly workspaceRoot: string;
  /**
   * The start request's Agent observation hint. `null` means unobserved.
   * This is the selector, not the Session's persisted `agentType`: an
   * omitted hint must never quietly enable observation once an Adapter is
   * registered, and an explicit hint must not be ignored.
   */
  readonly agentKind: AgentKind | null;
  readonly launch: AgentRunLaunch;
}

export interface AgentRunFinishedInput {
  readonly sessionId: string;
  readonly runId: string;
}

const DEFAULT_DISPOSE_TIMEOUT_MS = 2_000;

/**
 * The one notification point `SessionRuntime` gains. It is deliberately
 * stated in the runtime's vocabulary — a launch, a Run, a Session — so the
 * runtime never learns what an Adapter is.
 *
 * Neither method may throw or reject: an Adapter failure must never stop a
 * Run. The runtime guards them anyway, because that invariant is too
 * important to rest on an implementation keeping its word.
 */
export interface AgentLaunchSeam {
  /**
   * Offered every Run before its PTY starts. Returns a replacement launch, or
   * `null` to leave the resolved launch exactly as it was.
   */
  runStarting(input: AgentRunStartInput): Promise<AgentRunLaunch | null>;
  /**
   * The Run's PTY exited or was stopped. Disposes any observation.
   *
   * Must be idempotent: the runtime reports a finished Run from both the exit
   * callback and the start-rollback path, and a rollback that waits for the
   * PTY to exit legitimately produces both.
   */
  runFinished(input: AgentRunFinishedInput): Promise<void>;
}

interface ActiveObservation {
  readonly sessionId: string;
  readonly pipeline: AdapterEventPipeline;
  readonly observation: AgentObservation;
}

/**
 * Wires Registry → pipeline → model behind the runtime's seam. This is the
 * only place the three meet, and it is what makes the WP6 infrastructure real
 * without giving `SessionRuntime` any Adapter knowledge.
 *
 * With no Adapter registered for a Session's Agent type, `runStarting`
 * returns `null` and the Run proceeds exactly as it does today.
 */
export class AgentLaunchCoordinator implements AgentLaunchSeam {
  readonly #registry: AdapterRegistry;
  readonly #model: AgentStatusModel;
  readonly #logSink: StructuredLogSink;
  readonly #active = new Map<string, ActiveObservation>();
  readonly #finishing = new Map<string, Promise<void>>();
  readonly #disposeTimeoutMs: number;
  /**
   * Runs this coordinator has been told about and not yet finished, observed
   * or not. It is what makes `runFinished` idempotent, and it is bounded by
   * the live Runs rather than growing with the process.
   */
  readonly #live = new Set<string>();

  constructor(
    registry: AdapterRegistry,
    model: AgentStatusModel,
    logSink: StructuredLogSink = consoleStructuredLogSink,
    disposeTimeoutMs: number = DEFAULT_DISPOSE_TIMEOUT_MS
  ) {
    if (
      !Number.isInteger(disposeTimeoutMs) ||
      disposeTimeoutMs <= 0
    ) {
      throw new RangeError(
        `Agent observation dispose timeout must be a positive integer, received ${disposeTimeoutMs}`
      );
    }
    this.#registry = registry;
    this.#model = model;
    this.#logSink = logSink;
    this.#disposeTimeoutMs = disposeTimeoutMs;
  }

  async runStarting(
    input: AgentRunStartInput
  ): Promise<AgentRunLaunch | null> {
    // Every Run the seam offers is live from here, observed or not, so its
    // teardown is recognised exactly once whichever path reports it.
    this.#live.add(input.runId);
    const agentKind = input.agentKind;
    if (agentKind === null) {
      // Unobserved — every Run in WP6 production, and the *only* shape that
      // means "no Agent was asked for". The Session still gets a Snapshot so
      // the read model knows this Run carries no Agent facts.
      this.#model.runStarted({
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
        runId: input.runId,
        observation: null
      });
      return null;
    }

    const adapter = this.#registry.get(agentKind);
    if (adapter === undefined) {
      // A hint naming a kind nothing is registered for is an establishment
      // failure like any other: the Run asked for an Agent and did not get
      // one, so it must not read as a plain shell that never asked.
      this.#failToEstablish(
        input,
        agentKind,
        'not_installed',
        `no Adapter is registered for agent kind '${agentKind}'`
      );
      return null;
    }

    let probe;
    try {
      probe = await this.#registry.probe(agentKind);
    } catch (error) {
      // The registry answers with typed failures, but an Adapter can still
      // break it in a way it did not anticipate. A rejected probe must not
      // escape past the point where status is published, or the Session shows
      // no Agent Status at all while the base PTY runs.
      this.#failToEstablish(
        input,
        agentKind,
        'version_detection_failed',
        'the Adapter probe could not be completed',
        error
      );
      return null;
    }
    if (!probe.ok) {
      // A probe failure is an integration fact, not a launch failure: the Run
      // starts unchanged. But it is not "unobserved" either — this Run asked
      // for an Agent and did not get one, and which failure occurred is
      // exactly what a user needs to diagnose it.
      this.#failToEstablish(
        input,
        agentKind,
        probe.reason,
        probe.detail ?? `Adapter probe failed: ${probe.reason}`
      );
      return null;
    }

    let prepared;
    try {
      prepared = await adapter.prepareLaunch(
        freezeLaunchInput({
          sessionId: input.sessionId,
          runId: input.runId,
          workspaceId: input.workspaceId,
          workspaceRoot: input.workspaceRoot,
          command: input.launch.executablePath,
          args: input.launch.args,
          env: input.launch.env,
          cwd: input.launch.cwd
        })
      );
    } catch (error) {
      // Nothing has been published for this Run yet, so without this the
      // Session would show no Agent Status at all — or worse, whatever the
      // previous Run left behind — while the base PTY runs on.
      this.#failToEstablish(
        input,
        agentKind,
        'adapter_launch_failed',
        'the Adapter could not prepare the launch',
        error
      );
      return null;
    }

    this.#model.runStarted({
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      runId: input.runId,
      observation: {
        agentKind,
        capabilities: probe.capabilities,
        adapterVersion: probe.adapterVersion,
        contractVersion: probe.contractVersion
      }
    });

    const pipeline = new AdapterEventPipeline({
      runId: input.runId,
      sessionId: input.sessionId,
      agentKind,
      authToken: prepared.bridge.authToken,
      contractVersion: probe.contractVersion,
      adapterVersion: probe.adapterVersion,
      capabilities: probe.capabilities,
      consumer: this.#model,
      logSink: this.#logSink
    });

    let observation: AgentObservation;
    try {
      observation = await adapter.observe(prepared, pipeline);
    } catch (error) {
      // `observe` may have retained the sink before failing a later setup
      // step. Left open, that producer could still submit valid events and
      // overwrite the failure we are about to record — while the fallback PTY
      // runs with no observation at all. Nothing may be accepted from here.
      pipeline.stopAccepting();
      // The binding is already published, and it must not be left claiming a
      // healthy integration that does not exist. The Session keeps its Agent
      // identity — an Adapter is installed and compatible, only the bridge
      // failed to open, and reporting that as "unobserved" would hide a real
      // failure behind a plain shell's shape.
      this.#model.degrade({
        runId: input.runId,
        agentSessionId: null,
        reason: 'bridge_disconnected',
        detail: 'the Agent Observation Bridge could not be opened',
        axes: ['activity', 'attention']
      });
      pipeline.closeWithFailure('observe_failed', error);
      // The prepared launch points at a bridge that is not listening, so the
      // Run starts on the untouched original launch instead.
      return null;
    }

    this.#active.set(input.runId, {
      sessionId: input.sessionId,
      pipeline,
      observation
    });

    this.#log('info', 'agent.bridge.opened', input.runId, {
      sessionId: input.sessionId,
      agentKind,
      adapterVersion: probe.adapterVersion,
      contractVersion: probe.contractVersion
    });

    return {
      executablePath: prepared.command,
      args: prepared.args,
      cwd: prepared.cwd,
      env: { ...prepared.env }
    };
  }

  /**
   * The Run asked for an Agent and no observation could be established.
   * Publishes a correlated Snapshot that keeps the requested identity and
   * carries the typed reason, so the Session is diagnosable rather than
   * indistinguishable from a plain shell that never asked. The PTY Run is
   * untouched — this is an integration failure, not a launch failure.
   */
  #failToEstablish(
    input: AgentRunStartInput,
    agentKind: AgentKind,
    reason: AdapterDegradationReason,
    detail: string,
    error?: unknown
  ): void {
    this.#model.runStarted({
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      runId: input.runId,
      observation: null,
      requestedAgentKind: agentKind
    });
    this.#model.degrade({
      runId: input.runId,
      agentSessionId: null,
      reason,
      detail,
      axes: ['activity', 'attention']
    });
    this.#log('warn', 'agent.bridge.failed', input.runId, {
      sessionId: input.sessionId,
      agentKind,
      reason
    }, error);
  }

  /**
   * Disposal is idempotent and bounded: the entry is removed before anything
   * async runs, so a second notification for the same Run finds nothing to
   * dispose. Event intake stops synchronously, while the terminal bridge log
   * waits for the disposal outcome. The model's own `runEnded` owns what an
   * exited Run's axes read.
   */
  runFinished(input: AgentRunFinishedInput): Promise<void> {
    const finishing = this.#finishing.get(input.runId);
    if (finishing !== undefined) {
      return finishing;
    }

    // Observably idempotent. The runtime finishes the seam from both the exit
    // callback and the start-rollback path, and a real `PtyManager.stop`
    // waits for that exit callback — so a rollback legitimately produces two
    // notifications. Without this the second would reach `runEnded` with a
    // Run the model has already ended and be logged as
    // `agent.status.ignored`, whose meaning is that Run-lifecycle wiring and
    // the pipeline disagree. A routine rollback must not fake that signal.
    if (!this.#live.delete(input.runId)) {
      return Promise.resolve();
    }

    this.#model.runEnded({
      sessionId: input.sessionId,
      runId: input.runId
    });

    const active = this.#active.get(input.runId);
    if (active === undefined) {
      return Promise.resolve();
    }
    this.#active.delete(input.runId);
    active.pipeline.stopAccepting();

    const operation = this.#disposeObservation(active, input.runId);
    this.#finishing.set(input.runId, operation);
    void operation.then(
      () => {
        if (this.#finishing.get(input.runId) === operation) {
          this.#finishing.delete(input.runId);
        }
      },
      () => {
        if (this.#finishing.get(input.runId) === operation) {
          this.#finishing.delete(input.runId);
        }
      }
    );
    return operation;
  }

  /**
   * Adapter disposal is awaited but cannot hold shutdown forever. The
   * Adapter contract requires bounded cleanup; the coordinator enforces that
   * requirement so a broken implementation becomes one correlated terminal
   * failure rather than an application process that never exits.
   */
  async #disposeObservation(
    active: ActiveObservation,
    runId: string
  ): Promise<void> {
    try {
      const disposal = active.observation.dispose();
      await this.#withDisposeTimeout(disposal, runId);
    } catch (error) {
      active.pipeline.closeWithFailure('dispose_failed', error);
      return;
    }
    active.pipeline.close();
  }

  #withDisposeTimeout(
    disposal: Promise<void>,
    runId: string
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(
          new Error(
            `Agent observation disposal exceeded ${this.#disposeTimeoutMs}ms for Run ${runId}`
          )
        );
      }, this.#disposeTimeoutMs);

      void disposal.then(
        () => {
          clearTimeout(timeout);
          resolve();
        },
        (error: unknown) => {
          clearTimeout(timeout);
          reject(error);
        }
      );
    });
  }

  #log(
    level: 'info' | 'warn',
    event: string,
    runId: string,
    context: Record<string, string | number | boolean | null>,
    error?: unknown
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level,
      component: 'agent-launch-coordinator',
      event,
      runId,
      durationMs: undefined,
      context,
      error: error === undefined ? undefined : serializeError(error)
    });
  }
}
