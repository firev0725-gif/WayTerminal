import { describe, expect, test, vi } from 'vitest';

import {
  createGitCommandRunner,
  type GitExecFile
} from '../src-main/git/git-command-runner';
import type { StructuredLogSink } from '../src-main/observability/structured-logger';

describe('Git command runner', () => {
  test('executes git with an argument array and logs metadata without pathspecs', async () => {
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const execFileImpl = vi.fn<GitExecFile>(async () => ({
      stdout: Buffer.from('result\0', 'utf8'),
      stderr: Buffer.alloc(0),
      error: null
    }));
    const runner = createGitCommandRunner({
      execFileImpl,
      logSink: { write: (entry) => logs.push(entry) }
    });

    await expect(
      runner.run({
        cwd: 'C:\\workspace\\frontend',
        args: [
          'status',
          '--porcelain=v2',
          '-z',
          '--',
          'private path.ts'
        ]
      })
    ).resolves.toEqual({ stdout: 'result\0', stderr: '' });

    expect(execFileImpl).toHaveBeenCalledWith(
      'git',
      [
        '-c',
        'core.quotepath=false',
        '--no-optional-locks',
        '--literal-pathspecs',
        'status',
        '--porcelain=v2',
        '-z',
        '--',
        'private path.ts'
      ],
      expect.objectContaining({
        cwd: 'C:\\workspace\\frontend',
        timeout: 10_000,
        maxBuffer: 4 * 1_024 * 1_024,
        windowsHide: true,
        env: expect.objectContaining({
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0'
        })
      })
    );
    expect(logs.at(-1)).toMatchObject({
      component: 'git-workbench',
      event: 'git.command.succeeded',
      context: {
        subcommand: 'status',
        argumentCount: 5,
        exitCode: 0
      }
    });
    expect(JSON.stringify(logs)).not.toContain('private path.ts');
  });

  test('accepts an explicitly declared non-zero data exit and logs the actual code', async () => {
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const execFileImpl = vi.fn<GitExecFile>(async () => ({
      stdout: Buffer.from('2\t0\t/dev/null => fresh.txt\n', 'utf8'),
      stderr: Buffer.alloc(0),
      error: Object.assign(new Error('git diff found differences'), {
        code: 1
      })
    }));
    const runner = createGitCommandRunner({
      execFileImpl,
      logSink: { write: (entry) => logs.push(entry) }
    });

    await expect(
      runner.run({
        cwd: 'C:\\workspace\\frontend',
        args: [
          'diff',
          '--no-index',
          '--numstat',
          '-z',
          '--',
          '/dev/null',
          'fresh.txt'
        ],
        acceptNoIndexDifferences: true
      })
    ).resolves.toEqual({
      stdout: '2\t0\t/dev/null => fresh.txt\n',
      stderr: ''
    });
    expect(logs.at(-1)).toMatchObject({
      component: 'git-workbench',
      event: 'git.command.succeeded',
      context: {
        subcommand: 'diff',
        argumentCount: 7,
        exitCode: 1
      }
    });
  });

  test('does not let another command opt into the no-index data exit', async () => {
    const execFileImpl = vi.fn<GitExecFile>(async () => ({
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('status failed', 'utf8'),
      error: Object.assign(new Error('git status failed'), {
        code: 1
      })
    }));
    const runner = createGitCommandRunner({
      execFileImpl,
      logSink: { write: () => undefined }
    });

    await expect(
      runner.run({
        cwd: 'C:\\workspace\\frontend',
        args: ['status', '--porcelain=v2', '-z'],
        acceptNoIndexDifferences: true
      })
    ).rejects.toMatchObject({
      code: 'GIT_COMMAND_FAILED'
    });
  });

  test('turns a killed command into a sanitized observable timeout', async () => {
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const failure = Object.assign(
      new Error(
        'Command failed: git commit --message private message body'
      ),
      {
        killed: true,
        signal: 'SIGTERM' as const
      }
    );
    const execFileImpl = vi.fn<GitExecFile>(async () => ({
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('private hook output', 'utf8'),
      error: failure
    }));
    const runner = createGitCommandRunner({
      execFileImpl,
      logSink: { write: (entry) => logs.push(entry) }
    });

    await expect(
      runner.run({
        cwd: 'C:\\workspace\\frontend',
        args: ['commit', '--message', 'private message body'],
        timeoutMs: 17
      })
    ).rejects.toMatchObject({
      code: 'GIT_TIMEOUT',
      message: 'git did not finish within 17ms'
    });
    expect(logs.at(-1)).toMatchObject({
      component: 'git-workbench',
      event: 'git.command.failed',
      context: {
        subcommand: 'commit',
        argumentCount: 3,
        exitCode: null,
        code: 'GIT_TIMEOUT'
      }
    });
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('private message body');
    expect(serializedLogs).not.toContain('private hook output');
  });

  test('reports the explicit output cap even when the child was killed', async () => {
    const failure = Object.assign(
      new Error('stdout maxBuffer length exceeded'),
      {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        killed: true,
        signal: 'SIGTERM' as const
      }
    );
    const execFileImpl = vi.fn<GitExecFile>(async () => ({
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      error: failure
    }));
    const runner = createGitCommandRunner({
      execFileImpl,
      logSink: { write: () => undefined }
    });

    await expect(
      runner.run({
        cwd: 'C:\\workspace\\frontend',
        args: ['diff', '--', 'large-file.ts'],
        maxOutputBytes: 512
      })
    ).rejects.toMatchObject({
      code: 'OUTPUT_TOO_LARGE',
      message: 'git produced more than 512 bytes of output'
    });
    expect(execFileImpl).toHaveBeenCalledWith(
      'git',
      expect.any(Array),
      expect.objectContaining({ maxBuffer: 512 })
    );
  });
});
