import assert from "node:assert/strict";
import test from "node:test";
import {
  parseEvalSseFrame,
  streamEvalJobWithReconnect,
} from "./evalJobStream.ts";

function makeSseResponse(chunks, { status = 200, ok = true } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        if (chunk instanceof Error) {
          controller.error(chunk);
          return;
        }
        if (typeof chunk === "object" && chunk !== null && "delayMs" in chunk) {
          await new Promise((r) => setTimeout(r, chunk.delayMs));
          if (chunk.text) controller.enqueue(encoder.encode(chunk.text));
          continue;
        }
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return {
    ok,
    status,
    body: stream,
  };
}

test("parseEvalSseFrame handles standard data, CRLF, id prefixes, multi-line data, and comments", () => {
  assert.equal(parseEvalSseFrame(": keepalive"), null);
  assert.equal(parseEvalSseFrame("   \r\n  "), null);

  const ev1 = parseEvalSseFrame('data: {"type":"snapshot","job_id":"j1"}');
  assert.deepEqual(ev1, { type: "snapshot", job_id: "j1" });

  const ev2 = parseEvalSseFrame(
    'id: 42\r\nevent: message\r\ndata: {"type":"done","status":"completed",\r\ndata: "exit_code":0}'
  );
  assert.deepEqual(ev2, { type: "done", status: "completed", exit_code: 0 });

  assert.equal(parseEvalSseFrame("data: {malformed"), null);
});

test("streamEvalJobWithReconnect sends Accept: text/event-stream header and stops cleanly on done", async () => {
  const calls = [];
  const received = [];
  let doneCount = 0;
  let flushCount = 0;

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return makeSseResponse([
      ': keepalive\n\n',
      'data: {"type":"snapshot","job_id":"job_1","suite_id":"s1","status":"running","runs_requested":1,"case_ids_filter":"","total_cases":1,"total_iterations":1,"completed_iterations":0,"started_at":1,"finished_at":null,"active_cases":[],"live_turns":[],"case_results":[]}\r\n\r\n',
      'data: {"type":"done","status":"completed","exit_code":0,"suite_id":"s1"}\n\n',
    ]);
  };

  const result = await streamEvalJobWithReconnect({
    url: "/api/eval/jobs/job_1/stream",
    fetchFn: mockFetch,
    onEvent: (ev) => received.push(ev),
    onDone: () => {
      doneCount += 1;
    },
    onFlush: () => {
      flushCount += 1;
    },
    retryDelaysMs: [5, 10],
  });

  assert.equal(result.completed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init?.headers?.Accept, "text/event-stream");
  assert.deepEqual(
    received.map((e) => e.type),
    ["snapshot", "done"]
  );
  assert.equal(doneCount, 1);
  assert.ok(flushCount >= 1);
});

test("streamEvalJobWithReconnect retries after HTTP errors and premature stream EOF until done", async () => {
  let attempt = 0;
  const received = [];
  let exhausted = false;

  const mockFetch = async () => {
    attempt += 1;
    if (attempt === 1) {
      return { ok: false, status: 502, body: null };
    }
    if (attempt === 2) {
      // Drops mid-stream without done
      return makeSseResponse([
        'data: {"type":"case_progress","case_id":"C1","run_index":1,"total_runs":1,"case_index":0,"total_cases":1,"stage":"started","current_turn":0,"total_turns":1}\n\n',
      ]);
    }
    return makeSseResponse([
      'data: {"type":"done","status":"completed","exit_code":0,"suite_id":"s1"}\n\n',
    ]);
  };

  const result = await streamEvalJobWithReconnect({
    url: "/api/eval/jobs/job_retry/stream",
    fetchFn: mockFetch,
    onEvent: (ev) => received.push(ev),
    onReconnectExhausted: () => {
      exhausted = true;
    },
    retryDelaysMs: [1, 1, 1],
  });

  assert.equal(attempt, 3);
  assert.equal(result.completed, true);
  assert.equal(exhausted, false);
  assert.deepEqual(
    received.map((e) => e.type),
    ["case_progress", "done"]
  );
});

test("streamEvalJobWithReconnect invokes onReconnectExhausted after max retries and aborts cleanly", async () => {
  let attempts = 0;
  let exhaustedCount = 0;

  const res = await streamEvalJobWithReconnect({
    url: "/api/eval/jobs/job_fail/stream",
    fetchFn: async () => {
      attempts += 1;
      throw new Error("network down");
    },
    onEvent: () => {},
    onReconnectExhausted: () => {
      exhaustedCount += 1;
    },
    retryDelaysMs: [1, 1],
  });

  assert.equal(attempts, 3); // 1 initial + 2 retries
  assert.equal(res.completed, false);
  assert.equal(res.aborted, false);
  assert.equal(exhaustedCount, 1);

  const controller = new AbortController();
  let abortAttempts = 0;
  let abortExhausted = 0;
  const abortRes = await streamEvalJobWithReconnect({
    url: "/api/eval/jobs/job_abort/stream",
    signal: controller.signal,
    fetchFn: async () => {
      abortAttempts += 1;
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    },
    onEvent: () => {},
    onReconnectExhausted: () => {
      abortExhausted += 1;
    },
    retryDelaysMs: [1, 1],
  });
  assert.equal(abortAttempts, 1);
  assert.equal(abortRes.aborted, true);
  assert.equal(abortExhausted, 0);
});
