import { shallowRef, type ShallowRef } from 'vue';

import type {
  PromptApi,
  PromptComposerSnapshot,
  PromptHistoryEntry,
  PromptSendResult
} from '../../src-shared/prompt-contract';

export interface PromptComposerViewState {
  sessionId: string | null;
  draft: string;
  history: PromptHistoryEntry[];
  loading: boolean;
  saving: boolean;
  sending: boolean;
  sendBlocked: boolean;
  error: { code: string; message: string } | null;
}

interface PromptComposerControllerOptions {
  debounceMs?: number;
  createSubmissionId?: () => string;
}

const EMPTY_STATE: PromptComposerViewState = {
  sessionId: null,
  draft: '',
  history: [],
  loading: false,
  saving: false,
  sending: false,
  sendBlocked: false,
  error: null
};

export class PromptComposerController {
  readonly state: ShallowRef<PromptComposerViewState> =
    shallowRef({ ...EMPTY_STATE });
  readonly #debounceMs: number;
  readonly #createSubmissionId: () => string;
  #generation = 0;
  #dirty = false;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #saveChain: Promise<boolean> = Promise.resolve(true);

  constructor(
    private readonly api: PromptApi,
    options: PromptComposerControllerOptions = {}
  ) {
    this.#debounceMs = options.debounceMs ?? 500;
    this.#createSubmissionId =
      options.createSubmissionId ?? (() => crypto.randomUUID());
  }

  async activate(sessionId: string): Promise<boolean> {
    const generation = ++this.#generation;
    if (!(await this.flush())) {
      return false;
    }
    if (generation !== this.#generation) {
      return false;
    }

    this.state.value = {
      ...EMPTY_STATE,
      sessionId,
      loading: true
    };
    let result;
    try {
      result = await this.api.load({ sessionId });
    } catch (cause) {
      if (generation !== this.#generation) {
        return false;
      }
      this.state.value = {
        ...this.state.value,
        loading: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: `Prompt draft load failed: ${
            cause instanceof Error
              ? cause.message
              : String(cause)
          }`
        }
      };
      return false;
    }
    if (generation !== this.#generation) {
      return false;
    }
    if (!result.ok) {
      this.state.value = {
        ...this.state.value,
        loading: false,
        error: result.error
      };
      return false;
    }
    if (result.value.sessionId !== sessionId) {
      this.state.value = {
        ...this.state.value,
        loading: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: `Prompt snapshot belongs to Session ${result.value.sessionId}, not ${sessionId}`
        }
      };
      return false;
    }
    this.#applySnapshot(result.value);
    return true;
  }

  updateDraft(content: string): void {
    const current = this.state.value;
    if (current.sessionId === null || current.loading) {
      return;
    }
    this.state.value = {
      ...current,
      draft: content,
      sendBlocked:
        content === current.draft
          ? current.sendBlocked
          : false,
      error: null
    };
    this.#dirty = true;
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
    }
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      void this.flush();
    }, this.#debounceMs);
  }

  reuseHistory(submissionId: string): boolean {
    const entry = this.state.value.history.find(
      (candidate) =>
        candidate.submissionId === submissionId
    );
    if (entry === undefined) {
      return false;
    }
    this.updateDraft(entry.content);
    return true;
  }

  async flush(): Promise<boolean> {
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    if (!this.#dirty) {
      return await this.#saveChain;
    }

    const { sessionId, draft } = this.state.value;
    if (sessionId === null) {
      throw new Error(
        'Prompt draft is dirty without an active Session'
      );
    }
    this.#dirty = false;
    this.state.value = {
      ...this.state.value,
      saving: true
    };
    this.#saveChain = this.#saveChain.then(async () => {
      let result;
      try {
        result = await this.api.saveDraft({
          sessionId,
          content: draft
        });
      } catch (cause) {
        if (this.state.value.sessionId === sessionId) {
          this.state.value = {
            ...this.state.value,
            saving: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: `Prompt draft save failed: ${
                cause instanceof Error
                  ? cause.message
                  : String(cause)
              }`
            }
          };
          this.#dirty = true;
        }
        return false;
      }
      if (!result.ok) {
        if (this.state.value.sessionId === sessionId) {
          this.state.value = {
            ...this.state.value,
            saving: false,
            error: result.error
          };
          this.#dirty = true;
        }
        return false;
      }
      if (this.state.value.sessionId === sessionId) {
        this.state.value = {
          ...this.state.value,
          history: [...result.value.history],
          saving: false,
          error: null
        };
      }
      return true;
    });
    return await this.#saveChain;
  }

  async send(
    runId: string
  ): Promise<PromptSendResult | null> {
    const current = this.state.value;
    if (
      current.sessionId === null ||
      current.loading ||
      current.sending ||
      current.sendBlocked
    ) {
      return null;
    }
    if (current.draft.trim().length === 0) {
      this.state.value = {
        ...current,
        error: {
          code: 'EMPTY_PROMPT',
          message:
            'Prompt content must contain a non-whitespace character'
        }
      };
      return null;
    }
    if (!(await this.flush())) {
      return null;
    }

    const sessionId = this.state.value.sessionId;
    const content = this.state.value.draft;
    if (sessionId === null) {
      return null;
    }
    const generation = this.#generation;
    this.state.value = {
      ...this.state.value,
      sending: true,
      error: null
    };
    let result: PromptSendResult;
    try {
      result = await this.api.send({
        submissionId: this.#createSubmissionId(),
        sessionId,
        runId,
        content
      });
    } catch (cause) {
      if (
        generation === this.#generation &&
        this.state.value.sessionId === sessionId
      ) {
        this.state.value = {
          ...this.state.value,
          sending: false,
          sendBlocked: true,
          error: {
            code: 'INTERNAL_ERROR',
            message: `Prompt send failed: ${
              cause instanceof Error
                ? cause.message
                : String(cause)
            }`
          }
        };
      }
      return null;
    }
    if (
      generation !== this.#generation ||
      this.state.value.sessionId !== sessionId
    ) {
      return result;
    }
    if (result.ok) {
      this.#applySnapshot(result.value.snapshot);
      return result;
    }
    this.state.value = {
      ...this.state.value,
      sending: false,
      sendBlocked:
        result.error.delivery !== 'not-delivered',
      error: {
        code: result.error.code,
        message: result.error.message
      }
    };
    return result;
  }

  async dispose(): Promise<boolean> {
    this.#generation += 1;
    return await this.flush();
  }

  #applySnapshot(snapshot: PromptComposerSnapshot): void {
    this.#dirty = false;
    this.state.value = {
      sessionId: snapshot.sessionId,
      draft: snapshot.draft.content,
      history: [...snapshot.history],
      loading: false,
      saving: false,
      sending: false,
      sendBlocked: false,
      error: null
    };
  }
}
