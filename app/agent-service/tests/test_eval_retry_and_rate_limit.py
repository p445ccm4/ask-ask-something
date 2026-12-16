from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import json
from typing import Any

import httpx
import pytest

from ask_workbench import eval_runner


def test_parse_retry_after_numeric_and_http_date() -> None:
    assert eval_runner._parse_retry_after(None) is None
    assert eval_runner._parse_retry_after(httpx.Headers({})) is None
    assert eval_runner._parse_retry_after(httpx.Headers({"Retry-After": "invalid"})) is None

    assert eval_runner._parse_retry_after(httpx.Headers({"Retry-After": "0.1"})) == 0.5
    assert eval_runner._parse_retry_after(httpx.Headers({"Retry-After": "3.5"})) == 3.5
    assert eval_runner._parse_retry_after(httpx.Headers({"Retry-After": "120"})) == 60.0

    future_dt = datetime.now(timezone.utc) + timedelta(seconds=12)
    future_hdr = format_datetime(future_dt, usegmt=True)
    parsed_future = eval_runner._parse_retry_after(httpx.Headers({"Retry-After": future_hdr}))
    assert parsed_future is not None
    assert 8.0 <= parsed_future <= 13.0

    past_dt = datetime.now(timezone.utc) - timedelta(seconds=10)
    past_hdr = format_datetime(past_dt, usegmt=True)
    assert eval_runner._parse_retry_after(httpx.Headers({"Retry-After": past_hdr})) is None


def test_compute_backoff_delay_exponential_full_jitter(monkeypatch: pytest.MonkeyPatch) -> None:
    captured_ranges: list[tuple[float, float]] = []

    def fake_uniform(low: float, high: float) -> float:
        captured_ranges.append((low, high))
        return high

    monkeypatch.setattr(eval_runner.random, "uniform", fake_uniform)

    d0 = eval_runner._compute_backoff_delay(0, base_seconds=2.0, cap_seconds=45.0)
    d1 = eval_runner._compute_backoff_delay(1, base_seconds=2.0, cap_seconds=45.0)
    d2 = eval_runner._compute_backoff_delay(2, base_seconds=2.0, cap_seconds=45.0)
    d5 = eval_runner._compute_backoff_delay(5, base_seconds=2.0, cap_seconds=45.0)
    d_ra = eval_runner._compute_backoff_delay(0, base_seconds=2.0, cap_seconds=45.0, retry_after_s=12.0)

    assert captured_ranges[:4] == [(0.5, 2.0), (0.5, 4.0), (0.5, 8.0), (0.5, 45.0)]
    assert (d0, d1, d2, d5) == (2.0, 4.0, 8.0, 45.0)
    assert d_ra == 12.0


def _install_fake_clock(
    monkeypatch: pytest.MonkeyPatch,
    *,
    start: float = 100.0,
    events: list[str] | None = None,
) -> list[float]:
    now = start
    slept: list[float] = []

    def fake_monotonic() -> float:
        return now

    async def fake_sleep(seconds: float) -> None:
        nonlocal now
        slept.append(seconds)
        if events is not None:
            events.append("sleep")
        now += max(0.0, seconds)

    monkeypatch.setattr(eval_runner.time, "monotonic", fake_monotonic)
    monkeypatch.setattr(eval_runner.asyncio, "sleep", fake_sleep)
    return slept


@pytest.mark.asyncio
async def test_rate_limiter_shared_cooldown_gate_when_rps_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    slept = _install_fake_clock(monkeypatch)

    limiter = eval_runner._RateLimiter(0.0)
    await limiter.acquire()
    assert slept == []

    limiter.notify_cooldown(5.0)
    await limiter.acquire()
    assert slept == [5.0]

    # Subsequent acquire after cooldown expired should not sleep
    await limiter.acquire()
    assert slept == [5.0]


@pytest.mark.asyncio
async def test_run_with_retry_acquires_rate_limiter_outside_semaphore(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[str] = []
    sem = asyncio.Semaphore(1)
    slept = _install_fake_clock(monkeypatch, events=events)

    class SpyLimiter(eval_runner._RateLimiter):
        async def acquire(self) -> None:
            # Must not hold the semaphore while waiting in rate_limiter.acquire()
            assert not sem.locked()
            events.append("acquire")
            await super().acquire()

        def notify_cooldown(self, delay_seconds: float) -> None:
            events.append(f"cooldown:{delay_seconds > 0}")
            super().notify_cooldown(delay_seconds)

    limiter = SpyLimiter(0.0)
    calls = 0

    async def fn(attempt: int) -> str:
        nonlocal calls
        calls += 1
        assert sem.locked()
        events.append(f"attempt:{attempt}")
        if attempt == 0:
            raise eval_runner._RetryableCallError("HTTP 429: Too Many Requests", retry_after_s=3.0)
        return "ok"

    res = await eval_runner._run_with_retry(
        fn,
        max_retries=3,
        rate_limiter=limiter,
        semaphore=sem,
    )
    assert res == "ok"
    assert calls == 2
    assert len(slept) == 1 and slept[0] >= 3.0
    assert events == ["acquire", "attempt:0", "cooldown:True", "sleep", "acquire", "attempt:1"]


@pytest.mark.asyncio
async def test_execute_turn_retries_429_json_and_sse_with_cooldown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stream_events: list[dict[str, Any]] = []
    sleeps = _install_fake_clock(monkeypatch)
    monkeypatch.setattr(eval_runner.random, "uniform", lambda _a, b: b)

    # 1) JSON mode: 429 with Retry-After -> 200
    json_calls = 0

    def json_handler(request: httpx.Request) -> httpx.Response:
        nonlocal json_calls
        json_calls += 1
        if json_calls == 1:
            return httpx.Response(429, headers={"Retry-After": "4"}, text="rate limited")
        return httpx.Response(200, json={"text": "Recovered JSON", "sources": []})

    limiter_json = eval_runner._RateLimiter(0.0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(json_handler)) as client:
        out_json = await eval_runner.execute_turn(
            history_turns=[],
            question="Hello?",
            client=client,
            config={
                "endpoint": "https://agent.invalid/chat",
                "auth": {"mode": "none"},
                "request": {"format": "simple-chat"},
                "response": {"mode": "json"},
            },
            max_retries=3,
            rate_limiter=limiter_json,
        )
    assert json_calls == 2
    assert out_json["error"] is None
    assert out_json["raw_response"]["text"] == "Recovered JSON"
    assert len(sleeps) == 1 and sleeps[0] >= 4.0

    # 2) SSE mode: 429 -> reset -> 200; and exhausted 429 returns error dict instead of raising
    sse_calls = 0

    def sse_handler(request: httpx.Request) -> httpx.Response:
        nonlocal sse_calls
        sse_calls += 1
        if sse_calls == 1:
            return httpx.Response(429, headers={"Retry-After": "2"}, text="busy")
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=b'data: {"text": "Recovered SSE"}\n\n',
        )

    limiter_sse = eval_runner._RateLimiter(0.0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(sse_handler)) as client:
        out_sse = await eval_runner.execute_turn(
            history_turns=[],
            question="Hello SSE?",
            client=client,
            config={
                "endpoint": "https://agent.invalid/stream",
                "auth": {"mode": "none"},
                "request": {"format": "simple-chat"},
                "response": {"mode": "sse"},
            },
            max_retries=3,
            rate_limiter=limiter_sse,
            on_stream_event=stream_events.append,
        )
    assert sse_calls == 2
    assert out_sse["error"] is None
    assert out_sse["raw_response"]["text"] == "Recovered SSE"
    assert {"type": "reset"} in stream_events
    assert len(sleeps) == 2

    def always_429(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, text="still rate limited")

    async with httpx.AsyncClient(transport=httpx.MockTransport(always_429)) as client:
        out_fail = await eval_runner.execute_turn(
            history_turns=[],
            question="Fail?",
            client=client,
            config={
                "endpoint": "https://agent.invalid/chat",
                "auth": {"mode": "none"},
                "request": {"format": "simple-chat"},
                "response": {"mode": "json"},
            },
            max_retries=2,
            rate_limiter=eval_runner._RateLimiter(0.0),
        )
    assert "429" in str(out_fail["error"])
    assert "429" in str(out_fail["raw_response"].get("error"))
    assert len(sleeps) == 3


@pytest.mark.asyncio
async def test_adk_session_and_artifact_download_retry_on_429(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleeps = _install_fake_clock(monkeypatch)
    monkeypatch.setattr(eval_runner.random, "uniform", lambda _a, b: b)

    session_calls = 0
    get_calls = 0
    art_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal session_calls, get_calls, art_calls
        if request.url.path.endswith(":query"):
            payload = json.loads(request.content.decode("utf-8"))
            method = payload.get("class_method")
            if method == "create_session":
                session_calls += 1
                if session_calls == 1:
                    return httpx.Response(429, headers={"Retry-After": "3"}, text="quota")
                return httpx.Response(200, json={"output": {"id": "sess-ok"}})
            if method == "get_session":
                get_calls += 1
                if get_calls == 1:
                    return httpx.Response(429, text="quota")
                return httpx.Response(200, json={"output": {"state": {"uploaded_files": ["a.pdf"]}}})
        if request.url.path.endswith("/deck.pptx"):
            art_calls += 1
            if art_calls == 1:
                return httpx.Response(429, headers={"Retry-After": "2"}, text="slow down")
            return httpx.Response(
                200,
                headers={"content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation"},
                content=b"PK\x03\x04pptx",
            )
        return httpx.Response(404, text="not found")

    limiter = eval_runner._RateLimiter(0.0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        sid = await eval_runner._create_adk_session(
            client,
            endpoint_url="https://agent.invalid/v1/projects/p/locations/us/reasoningEngines/1:streamQuery",
            auth_cfg={"mode": "none"},
            user_id="u1",
            rate_limiter=limiter,
        )
        assert sid == "sess-ok"
        assert session_calls == 2

        sess_obj = await eval_runner._get_adk_session(
            client,
            endpoint_url="https://agent.invalid/v1/projects/p/locations/us/reasoningEngines/1:streamQuery",
            auth_cfg={"mode": "none"},
            user_id="u1",
            session_id="sess-ok",
            rate_limiter=limiter,
        )
        assert sess_obj == {"state": {"uploaded_files": ["a.pdf"]}}
        assert get_calls == 2

        raw_bytes, ctype = await eval_runner._download_artifact_bytes(
            client,
            "https://storage.invalid/deck.pptx",
        )
        assert raw_bytes == b"PK\x03\x04pptx"
        assert "presentationml" in ctype
        assert art_calls == 2
        assert len(sleeps) == 3


@pytest.mark.asyncio
async def test_evaluate_turn_result_retries_429_and_notifies_cooldown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleeps = _install_fake_clock(monkeypatch)
    monkeypatch.setattr(eval_runner.random, "uniform", lambda _a, b: b)

    attempts = 0

    class FakeModels:
        async def generate_content(self, **_kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError("429 RESOURCE_EXHAUSTED: Quota exceeded")

            class Resp:
                text = json.dumps({"status": "PASS", "notes": ""})

            return Resp()

    class FakeAio:
        models = FakeModels()

    class FakeClient:
        aio = FakeAio()

    async def fake_get_client(_cfg: Any) -> Any:
        return FakeClient()

    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_get_client)

    cooldowns: list[float] = []
    judge_limiter = eval_runner._RateLimiter(0.0)
    orig_notify = judge_limiter.notify_cooldown

    def spy_notify(delay_s: float) -> None:
        cooldowns.append(delay_s)
        orig_notify(delay_s)

    monkeypatch.setattr(judge_limiter, "notify_cooldown", spy_notify)

    res = await eval_runner.evaluate_turn_result(
        record={
            "id": "CASE-429",
            "turn": 1,
            "question": "Hi",
            "expected": "Say hello",
            "raw_response": {"text": "Hello!", "sources": []},
        },
        history=None,
        agent_name="Agent",
        judge_cfg={"backend": "api-key", "model": "gemini-4-argon"},
        max_retries=3,
        judge_semaphore=asyncio.Semaphore(2),
        judge_rate_limiter=judge_limiter,
    )
    assert attempts == 2
    assert res == {"status": "PASS", "score": 1.0, "notes": ""}
    assert len(sleeps) == 1
    assert len(cooldowns) == 1 and cooldowns[0] > 0


@pytest.mark.asyncio
async def test_run_eval_batch_bounds_default_judge_concurrency(
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    active_judge = 0
    max_active_judge = 0

    async def fake_build_auth(*_a: Any, **_kw: Any) -> dict[str, str]:
        return {}

    async def fake_get_client(_cfg: Any) -> Any:
        return object()

    async def fake_execute_turn(**_kw: Any) -> dict[str, Any]:
        return {"raw_response": {"text": "ok", "sources": []}}

    async def fake_eval_turn(**kwargs: Any) -> dict[str, Any]:
        nonlocal active_judge, max_active_judge
        sem = kwargs.get("judge_semaphore")
        assert sem is not None
        async with sem:
            active_judge += 1
            max_active_judge = max(max_active_judge, active_judge)
            await asyncio.sleep(0.02)
            active_judge -= 1
        return {"status": "PASS", "score": 1.0, "notes": ""}

    monkeypatch.setattr(eval_runner, "_build_auth_headers_async", fake_build_auth)
    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_get_client)
    monkeypatch.setattr(eval_runner, "execute_turn", fake_execute_turn)
    monkeypatch.setattr(eval_runner, "evaluate_turn_result", fake_eval_turn)

    input_file = tmp_path / "questions.json"
    input_file.write_text(
        json.dumps(
            [
                {
                    "id": f"Q{i}",
                    "turns": [
                        {"question": "t1", "expected": "e1"},
                        {"question": "t2", "expected": "e2"},
                        {"question": "t3", "expected": "e3"},
                        {"question": "t4", "expected": "e4"},
                    ],
                }
                for i in range(4)
            ]
        ),
        encoding="utf-8",
    )

    await eval_runner.run_eval_batch(
        input_path=input_file,
        output_path=tmp_path / "results.json",
        config={
            "endpoint": "https://agent.invalid/chat",
            "auth": {"mode": "none"},
            "concurrency": 2,
        },
        evaluate=True,
    )
    # Without a default cap, 2 workers x 3 prior turns could fan out > 2; now capped at concurrency=2
    assert max_active_judge <= 2
