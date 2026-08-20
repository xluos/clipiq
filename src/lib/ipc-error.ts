export type IpcErrorPayload = {
  code: string;
  message: string;
  recoverable: boolean;
  userAction?: string;
  details?: unknown;
};

const IPC_ERROR_MARKER = "CLIPIQ_IPC_ERROR:";

export class ClipIqIpcError extends Error {
  readonly code: string;
  readonly recoverable: boolean;
  readonly userAction?: string;
  readonly details?: unknown;

  constructor(payload: IpcErrorPayload) {
    super(payload.message);
    this.name = "ClipIqIpcError";
    this.code = payload.code;
    this.recoverable = payload.recoverable;
    this.userAction = payload.userAction;
    this.details = payload.details;
  }
}

export function decodeIpcError(error: unknown): Error {
  if (error instanceof ClipIqIpcError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const markerIndex = message.indexOf(IPC_ERROR_MARKER);
  if (markerIndex < 0) return error instanceof Error ? error : new Error(message);
  const encoded = message.slice(markerIndex + IPC_ERROR_MARKER.length);
  try {
    return new ClipIqIpcError(JSON.parse(encoded) as IpcErrorPayload);
  } catch {
    return error instanceof Error ? error : new Error(message);
  }
}

export async function withStructuredIpcError<T>(task: Promise<T>): Promise<T> {
  try {
    return await task;
  } catch (error) {
    throw decodeIpcError(error);
  }
}
