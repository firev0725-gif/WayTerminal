export interface WebContentsBoundary {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface OwnedRun {
  sessionId: string;
  sender: WebContentsBoundary;
  unsubscribeData: () => void;
  unsubscribeExit: () => void;
}

/** Tracks which renderer owns which live PTY run and its session binding. */
export class RunOwnershipRegistry {
  readonly #byRunId = new Map<string, OwnedRun>();
  readonly #bySessionId = new Map<string, string>();

  set(runId: string, ownership: OwnedRun): void {
    this.#byRunId.set(runId, ownership);
    this.#bySessionId.set(ownership.sessionId, runId);
  }

  getByRunId(runId: string): OwnedRun | undefined {
    return this.#byRunId.get(runId);
  }

  getRunIdForSession(sessionId: string): string | undefined {
    return this.#bySessionId.get(sessionId);
  }

  delete(runId: string): void {
    const ownership = this.#byRunId.get(runId);
    if (ownership === undefined) {
      return;
    }
    this.#byRunId.delete(runId);
    const mapped = this.#bySessionId.get(ownership.sessionId);
    if (mapped === runId) {
      this.#bySessionId.delete(ownership.sessionId);
    }
  }

  clear(): void {
    for (const ownership of this.#byRunId.values()) {
      ownership.unsubscribeData();
      ownership.unsubscribeExit();
    }
    this.#byRunId.clear();
    this.#bySessionId.clear();
  }
}
