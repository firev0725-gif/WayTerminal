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
  type PromptHistoryEntry,
  type PromptSubmission,
  type SavePromptDraft
} from '../../src-shared/prompt-contract';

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
  persistence: PersistenceGateway;
  targetVerifier: PromptTargetVerifier;
  terminalWriter: PromptTerminalWriter;
  now?: () => string;
  logSink?: StructuredLogSink;
}

export class PromptCoordinator {
  readonly #persistence: PersistenceGateway;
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
    this.#persistence.getSession(sessionId);
    const draft = this.#persistence.database
      .prepare(
        `SELECT content, updated_at
         FROM prompt_drafts
         WHERE session_id = ?`
      )
      .get(sessionId) as
      | { content: string; updated_at: string }
      | undefined;
    const history = this.#persistence.database
      .prepare(
        `SELECT id, session_id, run_id, content, created_at
         FROM prompt_history
         WHERE session_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(sessionId, PROMPT_HISTORY_LIMIT) as Array<{
      id: string;
      session_id: string;
      run_id: string;
      content: string;
      created_at: string;
    }>;

    return {
      sessionId,
      draft:
        draft === undefined
          ? { content: '', updatedAt: null }
          : {
              content: draft.content,
              updatedAt: draft.updated_at
            },
      history: history.map(mapHistoryEntry)
    };
  }

  saveDraft(input: SavePromptDraft): PromptComposerSnapshot {
    this.#persistence.getSession(input.sessionId);
    assertPromptSize(input.content);
    const persist = this.#persistence.database.transaction(() => {
      if (input.content.length === 0) {
        this.#persistence.database
          .prepare(
            'DELETE FROM prompt_drafts WHERE session_id = ?'
          )
          .run(input.sessionId);
        return;
      }
      this.#persistence.database
        .prepare(
          `INSERT INTO prompt_drafts (
             session_id, content, updated_at
           ) VALUES (?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             content = excluded.content,
             updated_at = excluded.updated_at`
        )
        .run(input.sessionId, input.content, this.#now());
    });
    persist();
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
        lineCount: countLines(input.content),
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
    const recorded = this.#persistence.database
      .prepare(
        `SELECT id, session_id, run_id, content, created_at
         FROM prompt_history
         WHERE id = ?`
      )
      .get(input.submissionId) as
      | {
          id: string;
          session_id: string;
          run_id: string;
          content: string;
          created_at: string;
        }
      | undefined;
    if (recorded !== undefined) {
      if (
        recorded.session_id !== input.sessionId ||
        recorded.run_id !== input.runId ||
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
      const persist =
        this.#persistence.database.transaction(() => {
          this.#persistence.database
            .prepare(
              `INSERT INTO prompt_history (
                 id, session_id, run_id, content, created_at
               ) VALUES (?, ?, ?, ?, ?)`
            )
            .run(
              input.submissionId,
              input.sessionId,
              input.runId,
              input.content,
              this.#now()
            );
          this.#persistence.database
            .prepare(
              'DELETE FROM prompt_drafts WHERE session_id = ?'
            )
            .run(input.sessionId);
        });
      persist();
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
        lineCount: countLines(input.content)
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

function mapHistoryEntry(row: {
  id: string;
  session_id: string;
  run_id: string;
  content: string;
  created_at: string;
}): PromptHistoryEntry {
  return {
    submissionId: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    content: row.content,
    createdAt: row.created_at
  };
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

function countLines(content: string): number {
  return content.length === 0
    ? 0
    : content.split(/\r\n|\r|\n/).length;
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
