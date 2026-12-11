import type { EvalJobSseEvent } from "./types.ts";

export const DEFAULT_EVAL_STREAM_RETRY_DELAYS_MS = [
  600,
  1200,
  2500,
  5000,
  8000,
  10000,
] as const;

export function parseEvalSseFrame(rawFrame: string): EvalJobSseEvent | null {
  if (!rawFrame) return null;
  const lines = rawFrame.split(/\r?\n/);
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  const payload = dataLines.join("\n").trim();
  if (!payload) return null;

  try {
    return JSON.parse(payload) as EvalJobSseEvent;
  } catch {
    return null;
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof DOMException && err.name === "AbortError";
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) {
    return Promise.resolve(!signal?.aborted);
  }
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface StreamEvalJobOptions {
  url: string;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  onEvent: (ev: EvalJobSseEvent) => void | Promise<void>;
  onDone?: (ev: Extract<EvalJobSseEvent, { type: "done" }>) => void | Promise<void>;
  onFlush?: () => void;
  onReconnectExhausted?: () => void | Promise<void>;
  retryDelaysMs?: readonly number[];
}

export interface StreamEvalJobResult {
  completed: boolean;
  aborted: boolean;
  attempts: number;
}

export async function streamEvalJobWithReconnect({
  url,
  signal,
  fetchFn = fetch,
  onEvent,
  onDone,
  onFlush,
  onReconnectExhausted,
  retryDelaysMs = DEFAULT_EVAL_STREAM_RETRY_DELAYS_MS,
}: StreamEvalJobOptions): Promise<StreamEvalJobResult> {
  const maxAttempts = 1 + retryDelaysMs.length;
  let attempts = 0;

  while (attempts < maxAttempts) {
    if (signal?.aborted) {
      return { completed: false, aborted: true, attempts };
    }
    attempts += 1;
    let sawDone = false;

    try {
      const res = await fetchFn(url, {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        signal,
      });

      if (!res.ok || !res.body) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore body cancel error
        }
        throw new Error(`Eval stream HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleFrame = async (frame: string) => {
        const ev = parseEvalSseFrame(frame);
        if (!ev) return;
        await onEvent(ev);
        if (ev.type === "done") {
          sawDone = true;
          await onDone?.(ev);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || "";

        for (const frame of frames) {
          await handleFrame(frame);
        }
      }

      const tail = `${buffer}${decoder.decode()}`.trim();
      if (tail) {
        await handleFrame(tail);
      }

      if (sawDone) {
        return { completed: true, aborted: false, attempts };
      }
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { completed: false, aborted: true, attempts };
      }
    } finally {
      onFlush?.();
    }

    if (signal?.aborted) {
      return { completed: false, aborted: true, attempts };
    }

    if (attempts >= maxAttempts) {
      break;
    }

    const delayMs = retryDelaysMs[attempts - 1] ?? 5000;
    const waited = await sleepWithAbort(delayMs, signal);
    if (!waited) {
      return { completed: false, aborted: true, attempts };
    }
  }

  await onReconnectExhausted?.();
  return { completed: false, aborted: false, attempts };
}
