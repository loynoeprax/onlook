import { spawn, type ChildProcess } from 'node:child_process';
import { leadsOwnGroup, signalGroup } from '../../env/child.js';
import { isWindows } from '../../env/platform.js';
import { mergeEnv, runtimeEnvSync } from '../../env/shell-env.js';
import { terminateWindowsTree, windowsLaunch } from '../../env/windows.js';

/**
 * ACP is newline-delimited JSON-RPC 2.0 over stdio: every frame carries `jsonrpc`.
 * One peer, one child process, one line buffer.
 */

type RequestId = number | string;

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface Frame {
  jsonrpc?: string;
  id?: RequestId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export interface RpcHandlers {
  /** Notification from agent: no id, no reply. */
  onNotification?: (method: string, params: unknown) => void;
  /** Request from agent expecting a reply (`session/request_permission`). */
  onRequest?: (id: RequestId, method: string, params: unknown) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onStderr?: (text: string) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

class RpcClosedError extends Error {
  constructor(message = 'the agent closed the connection') {
    super(message);
    this.name = 'RpcClosedError';
  }
}

export class StdioRpc {
  private readonly child: ChildProcess;
  private readonly pending = new Map<RequestId, Pending>();
  private readonly handlers: RpcHandlers;
  private buffer = '';
  private nextId = 1;
  private closed = false;
  private exited = false;
  private closePromise?: Promise<void>;
  private readonly deadlineMs: number;

  constructor(
    command: string,
    args: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; deadlineMs?: number },
    handlers: RpcHandlers = {},
  ) {
    this.handlers = handlers;
    this.deadlineMs = options.deadlineMs ?? 30_000;
    const env = mergeEnv(options.env ?? runtimeEnvSync());
    const launch = windowsLaunch(command, [...args], env);
    this.child = spawn(launch.bin, launch.args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: leadsOwnGroup(),
      windowsHide: true,
      ...(launch.windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments: launch.windowsVerbatimArguments }),
    });
    this.child.stdin?.on('error', () => {});

    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => this.read(chunk));
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => this.handlers.onStderr?.(chunk));

    this.child.on('error', (error: Error) => {
      this.exited = true;
      this.fail(new Error(`could not start ${command}: ${error.message}`));
    });
    this.child.on('exit', (code, signal) => {
      this.exited = true;
      this.fail(new RpcClosedError(`the agent exited (${signal ?? String(code)})`));
      this.handlers.onExit?.(code, signal);
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request(method: string, params: unknown, deadlineMs = this.deadlineMs): Promise<unknown> {
    if (this.closed) return Promise.reject(new RpcClosedError());
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = deadlineMs > 0
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`${method} did not answer within ${String(deadlineMs)}ms`));
          }, deadlineMs)
        : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', method, params });
  }

  respond(id: RequestId, result: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', id, result });
  }

  respondError(id: RequestId, code: number, message: string): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  close(graceMs = 2_000): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.closed = true;
    for (const [, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new RpcClosedError('the session closed'));
    }
    this.pending.clear();
    try {
      this.child.stdin?.end();
    } catch {
      // Ignore closed-pipe write end failures.
    }
    this.closePromise = this.terminateChild(graceMs);
    return this.closePromise;
  }

  private async terminateChild(graceMs: number): Promise<void> {
    if (this.exited || this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) {
      return;
    }
    const waitForExit = new Promise<void>((resolve) => {
      if (this.exited || this.child.exitCode !== null || this.child.signalCode !== null) {
        resolve();
        return;
      }
      const onDone = (): void => {
        this.child.off('exit', onDone);
        this.child.off('error', onDone);
        resolve();
      };
      this.child.on('exit', onDone);
      this.child.on('error', onDone);
    });

    if (isWindows()) {
      const pid = this.child.pid;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, graceMs);
        timer.unref();
      });
      try {
        await Promise.race([
          Promise.all([
            terminateWindowsTree(pid).catch(() => {
              this.child.kill();
            }),
            waitForExit,
          ]).then(() => undefined),
          grace,
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      return;
    }

    signalGroup(this.child, 'SIGTERM', 'signal-child');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const escalated = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        if (!this.exited && this.child.exitCode === null && this.child.signalCode === null) {
          signalGroup(this.child, 'SIGKILL', 'signal-child');
        }
        resolve();
      }, graceMs);
      timer.unref();
    });
    try {
      await Promise.race([waitForExit, escalated]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private write(frame: Frame): void {
    try {
      this.child.stdin?.write(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line !== '') this.dispatch(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private dispatch(line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line) as Frame;
    } catch {
      this.handlers.onStderr?.(line);
      return;
    }

    if (frame.method !== undefined) {
      if (frame.id === undefined) {
        this.handlers.onNotification?.(frame.method, frame.params);
        return;
      }
      this.handlers.onRequest?.(frame.id, frame.method, frame.params);
      return;
    }

    if (frame.id === undefined) return;
    const pending = this.pending.get(frame.id);
    if (pending === undefined) return;
    this.pending.delete(frame.id);
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    if (frame.error !== undefined) {
      pending.reject(new Error(`${frame.error.message} (${String(frame.error.code)})`));
      return;
    }
    pending.resolve(frame.result);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
