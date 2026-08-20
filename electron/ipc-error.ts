export type IpcErrorPayload = {
  code: string;
  message: string;
  recoverable: boolean;
  userAction?: string;
  details?: unknown;
};

const IPC_ERROR_MARKER = "CLIPIQ_IPC_ERROR:";

type ErrorBoundaryOptions = {
  code: string;
  recoverable?: boolean;
  userAction?: string;
  sanitize?: (message: string) => string;
  details?: unknown;
};

export function encodeIpcError(error: unknown, options: ErrorBoundaryOptions): Error {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const payload: IpcErrorPayload = {
    code: options.code,
    message: options.sanitize ? options.sanitize(rawMessage) : rawMessage,
    recoverable: options.recoverable ?? true,
    ...(options.userAction ? { userAction: options.userAction } : {}),
    ...(options.details !== undefined ? { details: options.details } : {}),
  };
  return new Error(`${IPC_ERROR_MARKER}${JSON.stringify(payload)}`);
}

export function withIpcErrorBoundary<Args extends unknown[], Result>(
  handler: (...args: Args) => Result | Promise<Result>,
  options: ErrorBoundaryOptions,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      throw encodeIpcError(error, options);
    }
  };
}
