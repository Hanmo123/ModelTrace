"""Offline checks for protocol rules and the interactive enrollment flow.

The end-to-end tests drive interactive.py through stdin against a local mock
provider; nothing touches the network or the repository's data files.
"""
from __future__ import annotations

import importlib.util
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
REPOSITORY = SCRIPTS.parents[3]
sys.path.insert(0, str(SCRIPTS))


def load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


protocols = load("protocols")
interactive = load("interactive")
KEY = "test-only-interactive-key"


class FakeResponse:
    def __init__(self, payload):
        self.body = json.dumps(payload).encode()

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class ProtocolTests(unittest.TestCase):
    def test_anthropic_roots_and_headers_match_the_web_client(self):
        self.assertEqual(protocols.anthropic_base_url("https://api.deepseek.com/anthropic/"), "https://api.deepseek.com/anthropic/v1")
        self.assertEqual(protocols.anthropic_base_url("https://relay.example/v1"), "https://relay.example/v1")
        self.assertEqual(protocols.request_base_url("https://api.deepseek.com", "chat"), "https://api.deepseek.com")
        official = protocols.anthropic_headers("https://api.anthropic.com/v1", "k")
        self.assertEqual(official, {"x-api-key": "k", "anthropic-version": "2023-06-01"})
        relay = protocols.anthropic_headers("https://relay.example/v1", "k")
        self.assertEqual(relay["Authorization"], "Bearer k")
        self.assertEqual(relay["x-api-key"], "k")
        for bad in ("ftp://x/v1", "https://u:p@x/v1", "https://x/v1?a=1", "https://x/v1/models", "https://x/v1/messages"):
            with self.assertRaises(ValueError, msg=bad):
                protocols.validate_root(bad)

    def test_list_models_paginates_anthropic_and_redacts_errors(self):
        seen = []

        def opener(request, timeout):
            seen.append((request.full_url, dict(request.header_items())))
            if "after_id" in request.full_url:
                return FakeResponse({"data": [{"id": "claude-a"}], "has_more": False})
            return FakeResponse({"data": [{"id": "claude-b"}, {"id": "bad id"}], "has_more": True, "last_id": "claude-b"})

        ids, first = protocols.list_models("https://relay.example/anthropic", KEY, "anthropic", opener=opener)
        self.assertEqual(ids, ["claude-a", "claude-b"])
        self.assertEqual(first, "https://relay.example/anthropic/v1/models")
        self.assertEqual(seen[1][0], "https://relay.example/anthropic/v1/models?limit=1000&after_id=claude-b")
        headers = {k.lower(): v for k, v in seen[0][1].items()}
        self.assertEqual(headers["authorization"], "Bearer " + KEY)
        self.assertEqual(headers["x-api-key"], KEY)

        seen.clear()
        protocols.list_models("https://api.openai.example/v1", KEY, "openai", opener=opener)
        headers = {k.lower(): v for k, v in seen[0][1].items()}
        self.assertNotIn("x-api-key", headers)
        self.assertNotIn("anthropic-version", headers)

        def failing(request, timeout):
            import io
            raise urllib.error.HTTPError(request.full_url, 401, "no", {}, io.BytesIO(json.dumps({"error": {"message": f"bad {KEY}"}}).encode()))

        with self.assertRaises(protocols.ModelListError) as caught:
            protocols.list_models("https://x.example/v1", KEY, "openai", opener=failing)
        self.assertEqual(caught.exception.status, 401)
        self.assertNotIn(KEY, str(caught.exception))

    def test_selection_labels_and_family_hints(self):
        self.assertEqual(interactive.parse_selection("1, 3 5-7,3", 9), [0, 2, 4, 5, 6])
        self.assertEqual(interactive.parse_selection("4-2", 5), [1, 2, 3])
        for bad in ("0", "10", "x", "1-99"):
            with self.assertRaises(ValueError):
                interactive.parse_selection(bad, 9)
        self.assertEqual(interactive.default_label("anthropic/claude-x-1::only=A,nofallback"), "claude-x-1")
        self.assertEqual(interactive.guess_family("DeepSeek-V4-Pro"), "deepseek")
        self.assertEqual(interactive.guess_family("o4-mini"), "gpt")
        self.assertEqual(interactive.guess_family("moonshot-kimi-k3"), "kimi")
        self.assertEqual(interactive.guess_family("qwen4-max"), "qwen")
        self.assertIsNone(interactive.guess_family("mistral-large"))


def mock_server(anthropic_lists=True, delay=0.0, throttle_first=0):
    """A provider serving /v1/models and /v1/messages with valid number lists.
    `delay` holds each answer open so overlapping requests can be counted;
    the first `throttle_first` POSTs get HTTP 429 with Retry-After: 0."""
    state = {"posts": [], "lists": [], "in_flight": 0, "peak": 0, "throttled": 0}
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, payload):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            headers = {k.lower(): v for k, v in self.headers.items()}
            state["lists"].append((self.path, headers))
            if self.path.startswith("/v1/models"):
                if "x-api-key" in headers and not anthropic_lists:
                    return self.reply(404, {"error": {"message": "not found"}})
                return self.reply(200, {"data": [{"id": "gpt-mock"}, {"id": "claude-mock"}, {"id": "other-mock"}]})
            self.reply(404, {})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            headers = {k.lower(): v for k, v in self.headers.items()}
            with lock:
                if state["throttled"] < throttle_first:
                    state["throttled"] += 1
                    throttled = True
                else:
                    throttled = False
                    state["posts"].append((self.path, headers, body))
                    state["in_flight"] += 1
                    state["peak"] = max(state["peak"], state["in_flight"])
            if throttled:
                payload = json.dumps({"error": {"message": "slow down"}}).encode()
                self.send_response(429)
                self.send_header("Retry-After", "0")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            time.sleep(delay)
            with lock:
                state["in_flight"] -= 1
            prompt = body["messages"][-1]["content"].split("Final task:")[-1]
            count = next(int(n) for n in re.findall(r"\d+", prompt) if 200 <= int(n) <= 340)
            rng = random.Random(prompt)
            text = ", ".join(str(rng.randint(1, 355)) for _ in range(count))
            self.reply(200, {
                "id": "msg_mock", "type": "message", "role": "assistant", "model": body["model"],
                "content": [{"type": "thinking", "thinking": "123 456"}, {"type": "text", "text": text}],
                "stop_reason": "end_turn", "usage": {"input_tokens": 1, "output_tokens": 1},
            })

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, state


class InteractiveFlowTests(unittest.TestCase):
    def run_script(self, args, answers, timeout=120):
        env = {**os.environ, "MODELTRACE_API_KEY": KEY, "PYTHONIOENCODING": "utf-8"}
        return subprocess.run(
            [sys.executable, "-X", "utf8", str(SCRIPTS / "interactive.py"), *args],
            input="\n".join(answers) + "\n", capture_output=True, text=True,
            encoding="utf-8", env=env, timeout=timeout,
        )

    def test_list_select_and_collect_anthropic_suite_end_to_end(self):
        server, state = mock_server()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        base = f"http://127.0.0.1:{server.server_port}/v1"
        before = {p: p.read_bytes() for p in (REPOSITORY / "data").glob("*_reference.jsonl")}
        result = self.run_script(
            ["--base-url", base, "--api", "anthropic", "--provider", "mock", "--work-dir", work.name],
            [
                "",            # use MODELTRACE_API_KEY
                "/claude",     # filter
                "a",           # select all shown
                "/",           # clear filter
                "d",           # done
                "",            # accept plan (label claude-mock, family claude)
                "",            # provider default temperature
                "",            # default 2 requests per model
                "y",           # start
                "n",           # do not import into the repository
            ],
        )
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertNotIn(KEY, output)
        self.assertIn("claude-mock: 完成", output)

        staging = Path(work.name) / "mock" / "claude-mock" / "reference.jsonl"
        rows = [json.loads(line) for line in staging.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 36)
        self.assertEqual({row["api_protocol"] for row in rows}, {"anthropic"})
        self.assertEqual({row["source"] for row in rows}, {"claude-mock"})
        self.assertEqual({row["family_id"] for row in rows}, {"claude"})
        self.assertNotIn(KEY, staging.read_text(encoding="utf-8"))
        # Thinking blocks are never part of the recorded answer.
        self.assertTrue(all("123 456" not in row["text"] for row in rows))

        self.assertEqual(len(state["posts"]), 36)
        for path, headers, body in state["posts"]:
            self.assertEqual(path, "/v1/messages")
            self.assertEqual(headers["x-api-key"], KEY)
            self.assertEqual(headers["authorization"], "Bearer " + KEY)
            self.assertEqual(headers["anthropic-version"], "2023-06-01")
            self.assertEqual(body["max_tokens"], 4096)
            self.assertEqual(body["model"], "claude-mock")
            self.assertEqual(len(body["messages"]), 1)
        with_system = [body for _, _, body in state["posts"] if body.get("system")]
        self.assertEqual(len(with_system), 12)  # 4 system-transport environments x 3
        self.assertTrue(all(h["x-api-key"] == KEY for _, h in state["lists"]))
        after = {p: p.read_bytes() for p in (REPOSITORY / "data").glob("*_reference.jsonl")}
        self.assertEqual(before, after, "Declining import must leave data untouched")

        # Rerunning offers resume; a complete checkpoint needs no new requests.
        result = self.run_script(
            ["--base-url", base, "--api", "anthropic", "--provider", "mock", "--work-dir", work.name],
            ["", "/claude", "a", "d", "", "", "", "", "y", "n"],
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("36/36", result.stdout)
        self.assertEqual(len(state["posts"]), 36)

    def test_missing_anthropic_list_explains_and_switches_interface(self):
        server, state = mock_server(anthropic_lists=False)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}/v1"
        result = self.run_script(
            ["--base-url", base, "--api", "anthropic", "--provider", "mock"],
            ["", "1", "q"],  # key, switch to OpenAI-style listing, quit at selection
        )
        self.assertEqual(result.returncode, 130, result.stdout)
        self.assertIn("HTTP 404", result.stdout)
        self.assertIn("没有模型列表", result.stdout)
        self.assertIn("gpt-mock", result.stdout)
        anthropic_call, openai_call = state["lists"]
        self.assertIn("x-api-key", anthropic_call[1])
        self.assertNotIn("x-api-key", openai_call[1])
        self.assertEqual(state["posts"], [])

    def test_existing_labels_are_flagged_and_cannot_be_reused(self):
        server, _ = mock_server()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}/v1"
        existing = next(iter(interactive.enrolled_labels()))
        result = self.run_script(
            ["--base-url", base, "--api", "chat", "--provider", "mock"],
            [
                "", f"+{existing}", "d",
                "1",          # edit the plan entry whose default label was rejected
                existing,     # try the enrolled label: refused
                "fresh-label-x",
                "gpt",
                "",           # confirm plan
                "",           # temperature
                "",           # requests per model
                "n",          # do not start
            ],
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("已录入", result.stdout)
        self.assertIn("标签已存在", result.stdout)
        self.assertIn("fresh-label-x", result.stdout)

    def test_parallel_models_and_requests_with_rate_limit_retry(self):
        server, state = mock_server(delay=0.05, throttle_first=1)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        base = f"http://127.0.0.1:{server.server_port}/v1"
        result = self.run_script(
            ["--base-url", base, "--api", "anthropic", "--provider", "mock", "--work-dir", work.name],
            [
                "",        # key
                "1,2",     # claude-mock, gpt-mock
                "d",
                "",        # accept plan
                "",        # temperature
                "4",       # requests per model
                "2",       # models at once
                "y",
                "n",
            ],
        )
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertIn("每个模型 4 个请求 × 同时 2 个模型 = 最多 8 个并发请求", output)
        self.assertIn("[claude-mock] Accepted 36/36", output)
        self.assertIn("[gpt-mock] Accepted 36/36", output)
        self.assertIn("attempt 1/3: HTTP 429", output)
        self.assertNotIn(KEY, output)
        self.assertEqual(len(state["posts"]), 72)
        self.assertGreater(state["peak"], 4, "both models should overlap with several requests each")
        self.assertLessEqual(state["peak"], 8)
        for label in ("claude-mock", "gpt-mock"):
            rows = (Path(work.name) / "mock" / label / "reference.jsonl").read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(rows), 36)

    def test_concurrency_limits_and_retry_delay(self):
        collect = load("collect")
        self.assertEqual(collect.retry_delay(1, "0"), 0.0)
        self.assertEqual(collect.retry_delay(1, "999"), collect.MAX_RETRY_WAIT)
        self.assertEqual(collect.retry_delay(2, None), 4.0)
        self.assertEqual(collect.retry_delay(2, "Wed, 21 Oct 2015 07:28:00 GMT"), 4.0)
        for flag, value in (("--concurrency", "0"), ("--concurrency", "17"), ("--parallel-models", "9")):
            result = self.run_script(["--base-url", "http://127.0.0.1:9/v1", flag, value], [])
            self.assertEqual(result.returncode, 2, result.stderr)


if __name__ == "__main__":
    unittest.main()
