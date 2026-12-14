import io
import json
import urllib.error
from collections import Counter
from itertools import pairwise

import pytest

from spike.eval import run_eval, summarize
from spike.load import hit_health

KEY = "fake-test-key-0123456789"
KNOWLEDGE = {"es": "BASE-EN-ESPANOL", "en": "ENGLISH-BASE"}


class Clock:
    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class Response(io.BytesIO):
    status = 200
    headers = {"cf-ray": "abc-BOG"}


def answer(text="ok"):
    parts = [{"text": "hidden", "thought": True}, {"text": text}]
    body = {
        "candidates": [{"content": {"parts": parts}}],
        "usageMetadata": {"promptTokenCount": 10, "totalTokenCount": 12},
    }
    return Response(json.dumps(body).encode())


def http_error(code, body=""):
    return urllib.error.HTTPError(
        "https://example.test", code, "error", {}, io.BytesIO(body.encode())
    )


@pytest.fixture
def clock(monkeypatch):
    fake = Clock()
    monkeypatch.setattr(run_eval, "time", fake)
    return fake


@pytest.fixture
def network(monkeypatch, clock):
    class Network:
        requests = []
        times = []
        reply = staticmethod(lambda request: answer())

        def urlopen(self, request, timeout):
            self.requests.append(request)
            self.times.append(clock.now)
            return self.reply(request)

    fake = Network()
    monkeypatch.setattr(run_eval.urllib.request, "urlopen", fake.urlopen)
    return fake


@pytest.fixture
def cli(monkeypatch, tmp_path):
    for lang, text in KNOWLEDGE.items():
        (tmp_path / lang).mkdir()
        (tmp_path / lang / "knowledge-base.md").write_text(text, encoding="utf-8")
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    out = tmp_path / "out" / "raw.json"

    def run():
        code = run_eval.main(["--kb-dir", str(tmp_path), "--out", str(out)])
        return code, out

    return run


def questions():
    return json.loads(run_eval.QUESTIONS.read_text(encoding="utf-8"))


def model_of(request):
    return request.full_url.rsplit("/", 1)[1].split(":")[0]


def test_prompt_uses_only_the_knowledge_base_of_the_question_language(network, cli):
    code, _ = cli()

    assert code == 0
    by_text = {q["text"]: q["lang"] for q in questions()}
    for request in network.requests:
        body = json.loads(request.data)
        lang = by_text[body["contents"][0]["parts"][0]["text"]]
        instruction = body["systemInstruction"]["parts"][0]["text"]
        other = "en" if lang == "es" else "es"
        assert KNOWLEDGE[lang] in instruction
        assert KNOWLEDGE[other] not in instruction


def test_key_travels_in_the_header_and_never_in_the_url(network, cli):
    cli()

    for request in network.requests:
        assert request.get_header("X-goog-api-key") == KEY
        assert KEY not in request.full_url
        assert KEY.encode() not in request.data


def test_answers_and_usage_are_saved_without_thoughts(network, cli):
    _, out = cli()

    results = json.loads(out.read_text(encoding="utf-8"))
    assert len(results) == 24
    assert results[0]["text"] == "ok"
    assert results[0]["usageMetadata"]["totalTokenCount"] == 12
    assert results[0]["latency_s"] == 0


@pytest.mark.parametrize(
    "failure",
    [
        http_error(403, f"denied for {KEY}"),
        http_error(500, "x" * 470 + KEY),
        ValueError(f"bad header {KEY}"),
    ],
)
def test_key_never_reaches_the_output(network, cli, capsys, failure):
    def reply(request):
        if isinstance(failure, urllib.error.HTTPError):
            failure.fp.seek(0)
        raise failure

    network.reply = reply

    code, out = cli()

    captured = capsys.readouterr()
    saved = out.read_text(encoding="utf-8")
    assert code == 1
    assert KEY[:8] not in saved + captured.out + captured.err


def test_key_echoed_in_an_answer_is_redacted(network, cli):
    network.reply = lambda request: answer(f"your key is {KEY}")

    _, out = cli()

    assert KEY not in out.read_text(encoding="utf-8")


def test_calls_stop_at_the_cap(network, clock, tmp_path):
    many = [
        {"id": f"q{n}", "lang": "en", "trap": False, "text": f"question {n}"}
        for n in range(30)
    ]

    results = run_eval.evaluate(many, KNOWLEDGE, KEY, tmp_path / "raw.json")

    assert len(network.requests) == run_eval.MAX_CALLS == 24
    assert results[-1]["error"] == "skipped: call cap reached"


def test_rate_limit_stops_that_model_without_retry(network, cli):
    def reply(request):
        if model_of(request) == "gemini-3.5-flash-lite":
            raise http_error(429, "quota")
        return answer()

    network.reply = reply

    code, out = cli()

    calls = Counter(model_of(request) for request in network.requests)
    assert calls == {"gemini-3.5-flash-lite": 1, "gemma-4-31b-it": 12}
    results = json.loads(out.read_text(encoding="utf-8"))
    assert results[1]["error"] == "skipped: model stopped after 429"
    assert code == 1


def test_other_errors_are_recorded_and_not_retried(network, cli):
    def reply(request):
        raise http_error(503, "unavailable")

    network.reply = reply

    cli()

    assert len(network.requests) == 24


@pytest.mark.parametrize("text", ["", " \n "])
def test_empty_answer_is_reported_as_an_error(network, cli, capsys, text):
    network.reply = lambda request: answer(text)

    code, out = cli()

    results = json.loads(out.read_text(encoding="utf-8"))
    assert code == 1
    assert {entry["error"] for entry in results} == {"empty answer"}
    assert "gemini-3.5-flash-lite es-1: empty answer" in capsys.readouterr().out


def test_calls_are_spaced_per_model(network, cli):
    cli()

    for model, minimum in (("gemini-3.5-flash-lite", 7), ("gemma-4-31b-it", 20)):
        times = [
            when
            for request, when in zip(network.requests, network.times, strict=True)
            if model_of(request) == model
        ]
        gaps = [after - before for before, after in pairwise(times)]
        assert gaps == [minimum] * 11


def test_question_set_is_balanced():
    items = questions()

    assert len(items) == 12
    assert len({q["id"] for q in items}) == 12
    assert Counter(q["lang"] for q in items) == {"es": 6, "en": 6}
    assert Counter(q["lang"] for q in items if q["trap"]) == {"es": 2, "en": 2}


@pytest.mark.parametrize("value", [None, "", "two words", f"{KEY}\nsecond"])
def test_missing_or_malformed_key_fails_without_calling(
    network, cli, monkeypatch, capsys, value
):
    if value is None:
        monkeypatch.delenv("GEMINI_API_KEY")
    else:
        monkeypatch.setenv("GEMINI_API_KEY", value)

    code, out = cli()

    assert code == 2
    assert not network.requests
    assert not out.exists()
    assert KEY not in capsys.readouterr().err


def test_summary_reports_excerpts_and_token_ranges(network, cli, capsys):
    network.reply = lambda request: answer("a|b " + "x" * 300)
    _, out = cli()
    capsys.readouterr()

    summarize.main([str(out)])

    report = capsys.readouterr().out
    assert "a\\|b " + "x" * 196 + " |" in report
    assert "| gemma-4-31b-it | es | 6/6 | 10 / 10 / 10 | - | 12 / 12 / 12 |" in report


def test_summary_does_not_count_a_blank_reply_as_answered(network, cli, capsys):
    network.reply = lambda request: answer(" \n ")
    _, out = cli()
    capsys.readouterr()

    summarize.main([str(out)])

    report = capsys.readouterr().out
    assert "| 200 |  |  |  | empty answer |" in report
    assert "| gemma-4-31b-it | es | 0/6 | - | - | - | - |" in report


@pytest.mark.parametrize(("status", "exit_code"), [(200, 0), (503, 1)])
def test_load_script_fails_unless_every_request_is_ok(
    monkeypatch, capsys, status, exit_code
):
    seen = []

    def urlopen(request, timeout):
        seen.append(request.full_url)
        if status != 200:
            raise urllib.error.HTTPError(
                request.full_url,
                status,
                "error",
                {"cf-ray": "abc-BOG"},
                io.BytesIO(b"error code: 1102"),
            )
        return Response()

    monkeypatch.setattr(hit_health.urllib.request, "urlopen", urlopen)

    assert hit_health.main(["https://worker.test/", "--count", "3"]) == exit_code
    assert seen == ["https://worker.test/health"] * 3
    assert "abc-BOG" in capsys.readouterr().out
