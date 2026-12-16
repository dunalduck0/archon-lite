import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  ApprovalRequiredError,
  ArchonError,
  CapabilityRevokedError,
  SandboxPolicyError,
  ValidationError,
} from './errors.js';

export const MAX_IPC_FRAME_BYTES = 1024 * 1024; // 1 MiB

export interface IpcRequest {
  readonly id: string;
  readonly op: string;
  readonly capabilityToken: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface IpcErrorPayload {
  readonly code: string;
  readonly message: string;
}

export interface IpcResponse<T = unknown> {
  readonly id: string;
  readonly ok: boolean;
  readonly result?: T;
  readonly error?: IpcErrorPayload;
}

export interface IpcClientOptions {
  /** Trusted $RUNTIME_DIRECTORY root that the Unix socket MUST reside inside. */
  readonly runtimeDirectory: string;
  /** Optional explicit socket path (must be confined directly inside `runtimeDirectory`); defaults to `<runtimeDirectory>/ipc.sock`. */
  readonly socketPath?: string;
  readonly timeoutMs?: number;
}

export interface IpcCallInput {
  readonly op: string;
  readonly capabilityToken: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface IpcClient {
  call<T = unknown>(input: IpcCallInput): Promise<T>;
}

const IPC_OP_REGEX = /^[a-z][a-z0-9_]{1,63}$/;
const IPC_SOCKET_BASENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function resolveIpcSocketPath(
  runtimeDirectory: string,
  socketFileName = 'ipc.sock',
): string {
  assertSecureRuntimeDir(runtimeDirectory);
  if (!IPC_SOCKET_BASENAME_REGEX.test(socketFileName)) {
    throw new SandboxPolicyError(`Invalid IPC socket file name "${socketFileName}".`);
  }
  return path.join(fs.realpathSync(runtimeDirectory), socketFileName);
}

export function assertSecureRuntimeDir(dirPath: string): void {
  if (!dirPath.startsWith('/') || dirPath.includes('\0')) {
    throw new SandboxPolicyError(`IPC runtime directory must be an absolute path: "${dirPath}".`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dirPath);
  } catch (err: unknown) {
    throw new SandboxPolicyError(
      `IPC runtime directory "${dirPath}" is inaccessible.`,
      { cause: err },
    );
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new SandboxPolicyError(
      `IPC runtime directory "${dirPath}" must be a real directory (symlinks are forbidden).`,
    );
  }
  const perms = stat.mode & 0o777;
  if ((perms & 0o077) !== 0) {
    throw new SandboxPolicyError(
      `IPC runtime directory "${dirPath}" has overly permissive mode 0${perms.toString(8)}; required 0700 or stricter.`,
    );
  }
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new SandboxPolicyError(
      `IPC runtime directory "${dirPath}" is owned by UID ${stat.uid}, expected current service UID ${currentUid}.`,
    );
  }
}

export function assertSecureIpcSocketPath(
  socketPath: string,
  expectedRuntimeDirectory?: string,
): void {
  if (!socketPath.startsWith('/') || socketPath.includes('\0')) {
    throw new SandboxPolicyError(`IPC socket path must be absolute: "${socketPath}".`);
  }
  const parentDir = path.dirname(socketPath);
  assertSecureRuntimeDir(parentDir);

  if (expectedRuntimeDirectory !== undefined) {
    assertSecureRuntimeDir(expectedRuntimeDirectory);
    const canonicalRuntime = fs.realpathSync(expectedRuntimeDirectory);
    const canonicalParent = fs.realpathSync(parentDir);
    if (canonicalParent !== canonicalRuntime) {
      throw new SandboxPolicyError(
        `IPC socket "${socketPath}" escapes configured runtime directory "${expectedRuntimeDirectory}".`,
      );
    }
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(socketPath);
  } catch (err: unknown) {
    throw new SandboxPolicyError(`IPC socket "${socketPath}" is inaccessible.`, { cause: err });
  }
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    throw new SandboxPolicyError(
      `IPC socket "${socketPath}" must be a Unix domain socket (symlinks are forbidden).`,
    );
  }
  const perms = stat.mode & 0o777;
  if ((perms & 0o077) !== 0) {
    throw new SandboxPolicyError(
      `IPC socket "${socketPath}" has overly permissive mode 0${perms.toString(8)}; required 0600.`,
    );
  }
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new SandboxPolicyError(
      `IPC socket "${socketPath}" is owned by UID ${stat.uid}, expected current service UID ${currentUid}.`,
    );
  }
}

function validateIpcRequestObject(parsed: unknown): IpcRequest {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('IPC request frame must decode to a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if ('ok' in obj) {
    throw new ValidationError('IPC request frame must not contain response field "ok".');
  }
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
    throw new ValidationError('IPC request frame requires a non-empty string "id".');
  }
  if (typeof obj.op !== 'string' || !IPC_OP_REGEX.test(obj.op)) {
    throw new ValidationError('IPC request requires a valid snake_case "op".');
  }
  if (typeof obj.capabilityToken !== 'string' || obj.capabilityToken.trim().length === 0) {
    throw new ValidationError('IPC request requires a non-empty "capabilityToken".');
  }
  if (
    typeof obj.payload !== 'object' ||
    obj.payload === null ||
    Array.isArray(obj.payload)
  ) {
    throw new ValidationError('IPC request requires a plain object "payload".');
  }

  return {
    id: obj.id,
    op: obj.op,
    capabilityToken: obj.capabilityToken,
    payload: obj.payload as Readonly<Record<string, unknown>>,
  };
}

function validateIpcResponseObject<T = unknown>(parsed: unknown): IpcResponse<T> {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('IPC response frame must decode to a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
    throw new ValidationError('IPC response frame requires a non-empty string "id".');
  }
  if (typeof obj.ok !== 'boolean') {
    throw new ValidationError('IPC response "ok" must be a boolean.');
  }
  if (!obj.ok) {
    if (
      typeof obj.error !== 'object' ||
      obj.error === null ||
      typeof (obj.error as { code?: unknown }).code !== 'string' ||
      typeof (obj.error as { message?: unknown }).message !== 'string'
    ) {
      throw new ValidationError('IPC error response requires { code, message }.');
    }
  }
  return obj as unknown as IpcResponse<T>;
}

function validateIpcObject(
  parsed: unknown,
  expectedKind?: 'request' | 'response',
): IpcRequest | IpcResponse {
  if (expectedKind === 'request') {
    return validateIpcRequestObject(parsed);
  }
  if (expectedKind === 'response') {
    return validateIpcResponseObject(parsed);
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && 'ok' in parsed) {
    return validateIpcResponseObject(parsed);
  }
  return validateIpcRequestObject(parsed);
}

export function encodeIpcFrame(message: IpcRequest | IpcResponse): Buffer {
  validateIpcObject(message);
  const encoded = Buffer.from(`${JSON.stringify(message)}\n`, 'utf8');
  if (encoded.byteLength > MAX_IPC_FRAME_BYTES) {
    throw new ValidationError(
      `IPC frame exceeds maximum allowed size (${MAX_IPC_FRAME_BYTES} bytes).`,
    );
  }
  return encoded;
}

function parseRawIpcJson(raw: Buffer | string): unknown {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
  if (buf.byteLength === 0 || buf.byteLength > MAX_IPC_FRAME_BYTES) {
    throw new ValidationError(
      `IPC frame size (${buf.byteLength} bytes) is out of allowed bounds.`,
    );
  }
  const text = buf.toString('utf8').trim();
  try {
    return JSON.parse(text);
  } catch (err: unknown) {
    throw new ValidationError('Malformed JSON in IPC frame.', { cause: err });
  }
}

export function decodeIpcRequest(raw: Buffer | string): IpcRequest {
  return validateIpcRequestObject(parseRawIpcJson(raw));
}

export function decodeIpcResponse<T = unknown>(raw: Buffer | string): IpcResponse<T> {
  return validateIpcResponseObject<T>(parseRawIpcJson(raw));
}

export function decodeIpcFrame<T extends IpcRequest | IpcResponse>(
  raw: Buffer | string,
  expectedKind?: 'request' | 'response',
): T {
  return validateIpcObject(parseRawIpcJson(raw), expectedKind) as T;
}

function mapIpcRemoteError(err: IpcErrorPayload): ArchonError {
  switch (err.code) {
    case 'CAPABILITY_REVOKED':
      return new CapabilityRevokedError(err.message);
    case 'VALIDATION_ERROR':
      return new ValidationError(err.message);
    case 'APPROVAL_REQUIRED':
      return new ApprovalRequiredError(err.message);
    case 'SANDBOX_POLICY_VIOLATION':
      return new SandboxPolicyError(err.message);
    default:
      return new ArchonError(err.code, err.message, 500);
  }
}

export function createIpcClient(options: IpcClientOptions): IpcClient {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const runtimeDirectory = options.runtimeDirectory;

  return {
    async call<T = unknown>(input: IpcCallInput): Promise<T> {
      const targetSocketPath =
        options.socketPath ?? resolveIpcSocketPath(runtimeDirectory, 'ipc.sock');
      assertSecureIpcSocketPath(targetSocketPath, runtimeDirectory);

      const req: IpcRequest = {
        id: crypto.randomUUID(),
        op: input.op,
        capabilityToken: input.capabilityToken,
        payload: input.payload,
      };
      const frame = encodeIpcFrame(req);

      return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            fn();
          }
        };

        const socket = net.createConnection({ path: targetSocketPath });
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        const timer = setTimeout(() => {
          socket.destroy();
          finish(() =>
            reject(
              new ArchonError(
                'IPC_TIMEOUT',
                `IPC call "${input.op}" timed out after ${timeoutMs}ms.`,
                504,
              ),
            ),
          );
        }, timeoutMs);

        socket.on('connect', () => {
          socket.write(frame);
        });

        socket.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_IPC_FRAME_BYTES) {
            socket.destroy();
            finish(() =>
              reject(
                new ValidationError(
                  `IPC response exceeded maximum frame size (${MAX_IPC_FRAME_BYTES} bytes).`,
                ),
              ),
            );
            return;
          }
          chunks.push(chunk);
          const combined = Buffer.concat(chunks);
          const nlIdx = combined.indexOf(0x0a);
          if (nlIdx !== -1) {
            socket.end();
            try {
              const resp = decodeIpcResponse<T>(combined.subarray(0, nlIdx + 1));
              if (resp.id !== req.id) {
                finish(() =>
                  reject(
                    new ValidationError(
                      `IPC response id mismatch (expected "${req.id}", got "${resp.id}").`,
                    ),
                  ),
                );
                return;
              }
              if (!resp.ok) {
                finish(() =>
                  reject(
                    mapIpcRemoteError(
                      resp.error ?? { code: 'IPC_ERROR', message: 'Unknown IPC error' },
                    ),
                  ),
                );
                return;
              }
              finish(() => resolve(resp.result as T));
            } catch (err: unknown) {
              finish(() => reject(err));
            }
          }
        });

        socket.on('error', (err: Error) => {
          finish(() =>
            reject(
              new ArchonError(
                'IPC_CONNECTION_ERROR',
                `IPC socket error on "${input.op}": ${err.message}`,
                503,
                { cause: err },
              ),
            ),
          );
        });

        socket.on('close', () => {
          finish(() =>
            reject(
              new ArchonError(
                'IPC_CLOSED_PREMATURELY',
                `IPC socket closed before completing "${input.op}".`,
                503,
              ),
            ),
          );
        });
      });
    },
  };
}
