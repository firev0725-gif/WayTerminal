export type StructuredLogLevel = 'info' | 'warn' | 'error';

export interface StructuredError {
  name: string;
  message: string;
  stack: string | undefined;
  cause: StructuredError | undefined;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: StructuredLogLevel;
  component: string;
  event: string;
  runId: string | undefined;
  durationMs: number | undefined;
  context: Record<string, string | number | boolean | null>;
  error: StructuredError | undefined;
}

export interface StructuredLogSink {
  write(entry: StructuredLogEntry): void;
}

export const consoleStructuredLogSink: StructuredLogSink = {
  write(entry) {
    const serialized = JSON.stringify(entry);
    if (entry.level === 'error') {
      console.error(serialized);
      return;
    }

    console.info(serialized);
  }
};

export function serializeError(error: unknown): StructuredError {
  if (!(error instanceof Error)) {
    return {
      name: 'NonErrorThrown',
      message: String(error),
      stack: undefined,
      cause: undefined
    };
  }

  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    cause:
      'cause' in error && error.cause !== undefined
        ? serializeError(error.cause)
        : undefined
  };
}
