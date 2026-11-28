import {
  ProviderAdapterError,
  type AdapterResponse,
  type MultimodalInputPart,
  type NormalizedUsage,
  type ProviderAdapterId,
  type ProviderConfig,
  type ResponseFormat,
} from "./types";

export const DEFAULT_TIMEOUT_MS = 90_000;
export const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 500;
export const MAX_DETERMINISTIC_SEED = 0xffff_ffff;

export type TimeoutSignalHandle = {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  isAbortedByCaller: () => boolean;
  cleanup: () => void;
};

/**
 * Combines an optional caller AbortSignal with a per-request timeout so hung
 * gateways or stalled SSE streams can never block indefinitely.
 */
export function createTimeoutSignal(options: {
  signal?: AbortSignal;
  timeoutMs?: number;
  adapterId?: ProviderAdapterId;
} = {}): TimeoutSignalHandle {
  const controller = new AbortController();
  const callerSignal = options.signal;
  const timeoutMs =
    options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;

  let timedOut = false;
  let abortedByCaller = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onCallerAbort = () => {
    if (controller.signal.aborted) return;
    abortedByCaller = true;
    controller.abort(
      new ProviderAdapterError("ABORTED", "请求已取消", {
        adapterId: options.adapterId,
        cause: callerSignal?.reason,
      }),
    );
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  if (
    !controller.signal.aborted &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
  ) {
    timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(
        new ProviderAdapterError(
          "TIMEOUT",
          `模型请求超时 (${timeoutMs}ms)`,
          { adapterId: options.adapterId },
        ),
      );
    }, timeoutMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as NodeJS.Timeout).unref?.();
    }
  }

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  };

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    isAbortedByCaller: () => abortedByCaller,
    cleanup,
  };
}

export function validateDeterministicSeed(
  seed: number | undefined,
): number | undefined {
  if (seed === undefined) return undefined;
  if (
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > MAX_DETERMINISTIC_SEED
  ) {
    throw new ProviderAdapterError(
      "INVALID_REQUEST",
      "seed must be an integer between 0 and 4294967295.",
    );
  }
  return seed;
}

export function deriveDefaultMaxTokens(
  contextSize?: number,
  options?: { minTokens?: number; maxTokensCap?: number; fallback?: number },
): number {
  const minTokens = options?.minTokens ?? 1500;
  const maxTokensCap = options?.maxTokensCap ?? 16_384;
  const fallback = options?.fallback ?? 4096;
  const ctx = Number(contextSize);
  if (!Number.isFinite(ctx) || ctx <= 0) return fallback;
  return Math.min(maxTokensCap, Math.max(minTokens, Math.floor(ctx * 0.25)));
}

export function resolveApiKey(config: ProviderConfig): string {
  return String(config.apiKey ?? config.apiKeyRef ?? "").trim();
}

export function normalizeBaseUrl(baseUrl: string): string {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export function hasVideoInputPart(parts: readonly MultimodalInputPart[]): boolean {
  return parts.some((part) => part.type === "video_url");
}

export function formatChatResponseFormat(
  responseFormat?: ResponseFormat,
): Record<string, unknown> | undefined {
  if (!responseFormat) return undefined;
  if (responseFormat.type === "json_schema") {
    if (responseFormat.json_schema) {
      return {
        type: "json_schema",
        json_schema: responseFormat.json_schema,
      };
    }
    return {
      type: "json_schema",
      json_schema: {
        name: responseFormat.name || "structured_response",
        ...(responseFormat.strict !== undefined
          ? { strict: responseFormat.strict }
          : {}),
        ...(responseFormat.description
          ? { description: responseFormat.description }
          : {}),
        schema: responseFormat.schema || { type: "object" },
      },
    };
  }
  return { type: responseFormat.type };
}

export function formatResponsesTextFormat(
  responseFormat?: ResponseFormat,
): Record<string, unknown> | undefined {
  if (!responseFormat) return undefined;
  if (responseFormat.type === "json_schema") {
    const spec = responseFormat.json_schema;
    return {
      type: "json_schema",
      name: spec?.name ?? responseFormat.name ?? "structured_response",
      ...(spec?.strict !== undefined
        ? { strict: spec.strict }
        : responseFormat.strict !== undefined
          ? { strict: responseFormat.strict }
          : {}),
      ...(spec?.description || responseFormat.description
        ? { description: spec?.description ?? responseFormat.description }
        : {}),
      schema: spec?.schema ?? responseFormat.schema ?? { type: "object" },
    };
  }
  return { type: responseFormat.type };
}

export function tryParseJsonFromText<T = unknown>(text: string): T | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Strip markdown code fences if present (e.g. ```json\n{...}\n```)
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        // fall through
      }
    }

    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]) as T;
      } catch {
        // fall through
      }
    }

    const arrayMatch = trimmed.match(/\[[\s\S]*\]/);
    if (arrayMatch) {
      try {
        return JSON.parse(arrayMatch[0]) as T;
      } catch {
        return null;
      }
    }

    return null;
  }
}

/**
 * Layer-3 fallback: when content does not yield valid JSON (e.g. a reasoning
 * model emitted its draft into reasoning_content), scan backward from the final
 * closing brace to rescue the last complete JSON object.
 */
export function tryRescueJsonFromReasoning<T = unknown>(
  reasoning: string,
): T | null {
  if (!reasoning) return null;
  const lastClose = reasoning.lastIndexOf("}");
  if (lastClose < 0) return null;

  let depth = 0;
  let inString = false;
  for (let i = lastClose; i >= 0; i--) {
    const ch = reasoning[i];
    if (ch === '"') {
      // Count preceding backslashes to distinguish escaped quotes
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && reasoning[j] === "\\"; j--) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) {
        inString = !inString;
      }
      continue;
    }
    if (inString) continue;
    if (ch === "}") {
      depth += 1;
    } else if (ch === "{") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(reasoning.slice(i, lastClose + 1)) as T;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function normalizeUsage(raw: unknown): NormalizedUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const prompt =
    Number(record.prompt_tokens ?? record.input_tokens ?? 0) || 0;
  const completion =
    Number(record.completion_tokens ?? record.output_tokens ?? 0) || 0;
  const total =
    Number(record.total_tokens ?? prompt + completion) || prompt + completion;
  if (prompt === 0 && completion === 0 && total === 0) return null;

  const promptDetails = record.prompt_tokens_details as
    | Record<string, unknown>
    | undefined;
  const inputDetails = record.input_tokens_details as
    | Record<string, unknown>
    | undefined;

  const cacheReadTokens =
    Number(
      promptDetails?.cached_tokens ??
        inputDetails?.cached_tokens ??
        record.cache_read_input_tokens ??
        0,
    ) || 0;
  const cacheCreationTokens =
    Number(record.cache_creation_input_tokens ?? 0) || 0;

  const result: NormalizedUsage = {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
  };
  if (cacheReadTokens > 0) result.cacheReadTokens = cacheReadTokens;
  if (cacheCreationTokens > 0) result.cacheCreationTokens = cacheCreationTokens;
  return result;
}

export function finalizeJsonResponse<T = unknown>(input: {
  rawText: string;
  reasoningText: string;
  usage: NormalizedUsage | null;
  model: string | null;
  latencyMs: number;
}): AdapterResponse<T> {
  const rawText = input.rawText || "";
  const reasoningText = input.reasoningText || "";
  const fromContent = tryParseJsonFromText<T>(rawText);
  if (fromContent !== null) {
    return {
      parsed: fromContent,
      rawText,
      reasoningText,
      parsedSource: "content",
      usage: input.usage,
      model: input.model,
      latencyMs: input.latencyMs,
    };
  }
  const fromReasoning = tryRescueJsonFromReasoning<T>(reasoningText);
  if (fromReasoning !== null) {
    return {
      parsed: fromReasoning,
      rawText,
      reasoningText,
      parsedSource: "reasoning",
      usage: input.usage,
      model: input.model,
      latencyMs: input.latencyMs,
    };
  }
  return {
    parsed: null,
    rawText,
    reasoningText,
    parsedSource: "none",
    usage: input.usage,
    model: input.model,
    latencyMs: input.latencyMs,
  };
}

export type StreamSseOptions = {
  signal?: AbortSignal;
};

/**
 * Reads an SSE response stream and invokes `onEvent` for each parsed JSON `data:`
 * payload. Immediately cancels the underlying reader on `[DONE]` so HTTP
 * keep-alive gateways cannot hang the call.
 */
export async function streamSSE(
  response: Pick<Response, "body">,
  onEvent: (event: Record<string, unknown>) => void,
  options?: StreamSseOptions,
): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const signal = options?.signal;
  let buffer = "";
  let receivedDone = false;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      throw normalizeAbortError(signal.reason);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      if (signal?.aborted) {
        throw normalizeAbortError(signal.reason);
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw normalizeAbortError(signal.reason);
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload) continue;
        if (payload === "[DONE]") {
          receivedDone = true;
          break;
        }
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === "object") {
            onEvent(parsed as Record<string, unknown>);
          }
        } catch {
          // Skip malformed SSE chunks
        }
      }
      if (receivedDone) {
        await reader.cancel().catch(() => {});
        break;
      }
    }

    // Flush any trailing line left in buffer if EOF arrived without newline
    if (!receivedDone && buffer.trim().startsWith("data:")) {
      const payload = buffer.trim().slice(5).trim();
      if (payload && payload !== "[DONE]") {
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === "object") {
            onEvent(parsed as Record<string, unknown>);
          }
        } catch {
          // ignore
        }
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export function normalizeAbortError(
  reason: unknown,
  fallbackAdapterId?: ProviderAdapterId,
): ProviderAdapterError {
  if (reason instanceof ProviderAdapterError) return reason;
  return new ProviderAdapterError("ABORTED", "请求已取消", {
    adapterId: fallbackAdapterId,
    cause: reason,
  });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(normalizeAbortError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(normalizeAbortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as NodeJS.Timeout).unref?.();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type TransientRetryOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  adapterId?: ProviderAdapterId;
  fetchImpl?: typeof fetch;
};

/**
 * Performs an HTTP fetch with bounded exponential-backoff retry for transient
 * failures (HTTP 429, 5xx, and network errors) and optional per-request timeout.
 * Never retries non-429 4xx responses, timeouts, or caller aborts.
 */
export async function fetchWithTransientRetry(
  endpoint: string,
  init: RequestInit,
  options: TransientRetryOptions = {},
): Promise<Response> {
  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
  );
  const baseDelayMs = Math.max(
    0,
    options.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
  );
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutHandle =
    options.timeoutMs !== undefined
      ? createTimeoutSignal({
          signal: options.signal ?? (init.signal || undefined),
          timeoutMs: options.timeoutMs,
          adapterId: options.adapterId,
        })
      : null;

  const activeSignal = timeoutHandle
    ? timeoutHandle.signal
    : options.signal ?? (init.signal || undefined);

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (activeSignal?.aborted) {
        throw normalizeAbortError(activeSignal.reason, options.adapterId);
      }

      let response: Response;
      try {
        response = await fetchFn(endpoint, {
          ...init,
          ...(activeSignal ? { signal: activeSignal } : {}),
        });
      } catch (err) {
        if (activeSignal?.aborted) {
          throw normalizeAbortError(activeSignal.reason, options.adapterId);
        }
        if (attempt === maxAttempts) {
          if (err instanceof ProviderAdapterError) throw err;
          throw new ProviderAdapterError(
            "HTTP_ERROR",
            `模型请求网络错误: ${err instanceof Error ? err.message : String(err)}`,
            { adapterId: options.adapterId, cause: err },
          );
        }
        const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
        await sleepAbortable(delayMs, activeSignal);
        continue;
      }

      if (response.ok) {
        return response;
      }

      const detail = await response.text().catch(() => "");
      const transient = response.status === 429 || response.status >= 500;
      if (!transient || attempt === maxAttempts) {
        throw new ProviderAdapterError(
          "HTTP_ERROR",
          `模型请求失败 ${response.status}: ${detail.slice(0, 500)}`,
          {
            status: response.status,
            adapterId: options.adapterId,
            details: detail.slice(0, 1000),
          },
        );
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      await sleepAbortable(delayMs, activeSignal);
    }

    throw new ProviderAdapterError("HTTP_ERROR", "模型请求失败", {
      adapterId: options.adapterId,
    });
  } finally {
    timeoutHandle?.cleanup();
  }
}

export type ConcurrencyPoolOptions = {
  concurrency: number;
  minIntervalMs?: number;
};

type QueuedTask = {
  run: () => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

/**
 * Lightweight bounded concurrency + optional pacing pool for high-concurrency
 * cloud batches (e.g. 8-12 concurrent DashScope video analyses) and strict
 * concurrency=1 serialization for local llama.cpp.
 */
export class AsyncConcurrencyPool {
  readonly concurrency: number;
  readonly minIntervalMs: number;
  private active = 0;
  private lastLaunchAt = 0;
  private queue: QueuedTask[] = [];
  private pacingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: number | ConcurrencyPoolOptions) {
    const concurrency =
      typeof options === "number" ? options : options.concurrency;
    const minIntervalMs =
      typeof options === "number" ? 0 : options.minIntervalMs ?? 0;

    if (!Number.isFinite(concurrency) || concurrency < 1) {
      throw new RangeError("concurrency must be a positive integer");
    }
    this.concurrency = Math.floor(concurrency);
    this.minIntervalMs = Math.max(0, minIntervalMs);
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(normalizeAbortError(signal.reason));
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueuedTask = {
        signal,
        reject,
        run: () => {
          if (entry.signal && entry.onAbort) {
            entry.signal.removeEventListener("abort", entry.onAbort);
          }
          if (entry.signal?.aborted) {
            this.active = Math.max(0, this.active - 1);
            reject(normalizeAbortError(entry.signal.reason));
            this.drain();
            return;
          }
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              this.active = Math.max(0, this.active - 1);
              this.drain();
            });
        },
      };

      if (signal) {
        entry.onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            reject(normalizeAbortError(signal.reason));
          }
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      this.queue.push(entry);
      this.drain();
    });
  }

  async map<T, R>(
    items: readonly T[],
    fn: (item: T, index: number) => Promise<R>,
    options?: { signal?: AbortSignal },
  ): Promise<R[]> {
    const signal = options?.signal;
    return Promise.all(
      items.map((item, index) => this.run(() => fn(item, index), signal)),
    );
  }

  private drain(): void {
    if (this.pacingTimer !== null) return;

    while (this.active < this.concurrency && this.queue.length > 0) {
      if (this.minIntervalMs > 0 && this.lastLaunchAt > 0) {
        const waitMs = this.minIntervalMs - (Date.now() - this.lastLaunchAt);
        if (waitMs > 0) {
          this.pacingTimer = setTimeout(() => {
            this.pacingTimer = null;
            this.drain();
          }, waitMs);
          if (
            typeof this.pacingTimer === "object" &&
            this.pacingTimer !== null &&
            "unref" in this.pacingTimer
          ) {
            (this.pacingTimer as NodeJS.Timeout).unref?.();
          }
          return;
        }
      }

      const next = this.queue.shift();
      if (!next) return;
      this.active += 1;
      this.lastLaunchAt = Date.now();
      next.run();
    }
  }
}
