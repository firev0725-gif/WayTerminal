import type { PersistenceGateway } from '../persistence/persistence-gateway';
import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import {
  PROMPT_HISTORY_LIMIT,
  PROMPT_MAX_BYTES,
  type PromptComposerSnapshot,
  type PromptSubmission,
  type SavePromptDraft
} from '../../src-shared/prompt-contract';
import { countTextLines } from '../../src-shared/text-metrics';

type PromptPersistenceBoundary = Pick<
  PersistenceGateway,
  | 'findPromptHistoryEntry'
  | 'getRun'
  | 'getSession'
  | 'readPromptComposer'
  | 'recordPromptDelivery'
  | 'savePromptDraft'
>;

export interface PromptTargetVerifier {
  assertWritableTarget(input: {
    senderId: number;
    sessionId: string;
    runId: string;
  }): void;
}

export interface PromptTerminalWriter {
  write(input: { runId: string; data: string }): void;
}

interface PromptCoordinatorOptions {
  persistence: PromptPersistenceBoundary;
  targetVerifier: PromptTargetVerifier;
  terminalWriter: PromptTerminalWriter;
  now?: () => string;
  logSink?: StructuredLogSink;
}

export class PromptCoordinator {
  readonly #persistence: PromptPersistenceBoundary;
  readonly #targetVerifier: PromptTargetVerifier;
  readonly #terminalWriter: PromptTerminalWriter;
  readonly #now: () => string;
  readonly #logSink: StructuredLogSink;

  constructor(options: PromptCoordinatorOptions) {
    this.#persistence = options.persistence;
    this.#targetVerifier = options.targetVerifier;
    this.#terminalWriter = options.terminalWriter;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#logSink =
      options.logSink ?? consoleStructuredLogSink;
  }

  load(sessionId: string): PromptComposerSnapshot {
    return this.#persistence.readPromptComposer(
      sessionId,
      PROMPT_HISTORY_LIMIT
    );
  }

  saveDraft(input: SavePromptDraft): PromptComposerSnapshot {
    assertPromptSize(input.content);
    this.#persistence.savePromptDraft({
      sessionId: input.sessionId,
      content: input.content,
      updatedAt: this.#now()
    });
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'prompt-coordinator',
      event: 'prompt.draft.saved',
      runId: undefined,
      durationMs: undefined,
      context: {
        sessionId: input.sessionId,
        byteLength: Buffer.byteLength(
          input.content,
          'utf8'
        ),
        lineCount: countTextLines(input.content),
        action:
          input.content.length === 0 ? 'delete' : 'upsert'
      },
      error: undefined
    });
    return this.load(input.sessionId);
  }

  send(
    input: PromptSubmission & { senderId: number }
  ): {
    delivery: 'delivered';
    snapshot: PromptComposerSnapshot;
  } {
    const startedAt = performance.now();
    if (input.content.trim().length === 0) {
      throw new PromptCoordinatorError(
        'EMPTY_PROMPT',
        'Prompt content must contain a non-whitespace character',
        { delivery: 'not-delivered' }
      );
    }
    assertPromptSize(input.content);
    this.#logSubmissionPhase(
      input,
      'started',
      startedAt
    );
    const recorded =
      this.#persistence.findPromptHistoryEntry(
        input.submissionId
      );
    if (recorded !== null) {
      if (
        recorded.sessionId !== input.sessionId ||
        recorded.runId !== input.runId ||
        recorded.content !== input.content
      ) {
        throw new PromptCoordinatorError(
          'INVALID_REQUEST',
          `Submission ${input.submissionId} conflicts with its recorded Prompt`,
          { delivery: 'not-delivered' }
        );
      }
      return {
        delivery: 'delivered',
        snapshot: this.load(input.sessionId)
      };
    }
    this.#persistence.getSession(input.sessionId);
    const run = this.#persistence.getRun(input.runId);
    if (
      run === null ||
      run.sessionId !== input.sessionId
    ) {
      throw new PromptCoordinatorError(
        'STALE_RUN',
        `Run ${input.runId} is not owned by Session ${input.sessionId}`,
        { delivery: 'not-delivered' }
      );
    }
    if (run.status !== 'running') {
      throw new PromptCoordinatorError(
        'SESSION_NOT_ACTIVE',
        `Run ${input.runId} is ${run.status}, not running`,
        { delivery: 'not-delivered' }
      );
    }
    try {
      this.#targetVerifier.assertWritableTarget({
        senderId: input.senderId,
        sessionId: input.sessionId,
        runId: input.runId
      });
      this.#logSubmissionPhase(
        input,
        'target-verified',
        startedAt
      );
    } catch (cause) {
      this.#logSubmissionPhase(
        input,
        'target-verified',
        startedAt,
        cause
      );
      throw cause;
    }

    try {
      this.#terminalWriter.write({
        runId: input.runId,
        data: normalizeForTerminal(input.content)
      });
      this.#logSubmissionPhase(
        input,
        'terminal-write',
        startedAt
      );
    } catch (cause) {
      this.#logSubmissionPhase(
        input,
        'terminal-write',
        startedAt,
        cause
      );
      throw new PromptCoordinatorError(
        'PROMPT_DELIVERY_UNKNOWN',
        `Prompt ${input.submissionId} delivery could not be proven`,
        { cause, delivery: 'unknown' }
      );
    }

    try {
      this.#persistence.recordPromptDelivery({
        submissionId: input.submissionId,
        sessionId: input.sessionId,
        runId: input.runId,
        content: input.content,
        createdAt: this.#now()
      });
      this.#logSubmissionPhase(
        input,
        'persistence',
        startedAt
      );
    } catch (cause) {
      this.#logSubmissionPhase(
        input,
        'persistence',
        startedAt,
        cause
      );
      throw new PromptCoordinatorError(
        'PROMPT_DELIVERED_PERSISTENCE_FAILED',
        `Prompt ${input.submissionId} was delivered but its history transaction failed`,
        { cause, delivery: 'delivered' }
      );
    }

    return {
      delivery: 'delivered',
      snapshot: this.load(input.sessionId)
    };
  }

  #logSubmissionPhase(
    input: PromptSubmission & { senderId: number },
    phase:
      | 'started'
      | 'target-verified'
      | 'terminal-write'
      | 'persistence',
    startedAt: number,
    cause?: unknown
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: cause === undefined ? 'info' : 'error',
      component: 'prompt-coordinator',
      event: 'prompt.submission.phase',
      runId: input.runId,
      durationMs: performance.now() - startedAt,
      context: {
        phase,
        senderId: input.senderId,
        submissionId: input.submissionId,
        sessionId: input.sessionId,
        byteLength: Buffer.byteLength(
          input.content,
          'utf8'
        ),
        lineCount: countTextLines(input.content)
      },
      error:
        cause === undefined
          ? undefined
          : serializeError(
              cause instanceof Error
                ? cause
                : new Error(String(cause))
            )
    });
  }
}

function assertPromptSize(content: string): void {
  if (Buffer.byteLength(content, 'utf8') > PROMPT_MAX_BYTES) {
    throw new PromptCoordinatorError(
      'PROMPT_TOO_LARGE',
      `Prompt content exceeds ${PROMPT_MAX_BYTES} UTF-8 bytes`,
      { delivery: 'not-delivered' }
    );
  }
}

function normalizeForTerminal(content: string): string {
  return `${content.replace(/\r\n|\r|\n/g, '\r')}\r`;
}

export class PromptCoordinatorError extends Error {
  readonly delivery: 'not-delivered' | 'unknown' | 'delivered';

  constructor(
    readonly code: string,
    message: string,
    options: ErrorOptions & {
      delivery?: 'not-delivered' | 'unknown' | 'delivered';
    } = {}
  ) {
    super(message, options);
    this.name = 'PromptCoordinatorError';
    this.delivery = options.delivery ?? 'not-delivered';
  }
}
