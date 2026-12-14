"""Ask Gemini and Gemma the fixed questions with the real knowledge base as context."""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

MODELS = ("gemini-3.5-flash-lite", "gemma-4-31b-it")
MIN_SECONDS_BETWEEN_CALLS = {"gemini-3.5-flash-lite": 7, "gemma-4-31b-it": 20}
MAX_CALLS = 24
TIMEOUT_SECONDS = 120
API = "https://generativelanguage.googleapis.com/v1beta/models"
QUESTIONS = Path(__file__).with_name("questions.json")

INSTRUCTION = """You are the assistant on Juan Pablo Salazar's personal website and \
you answer recruiters' questions about him.
Rules:
- Use only the facts in the knowledge base below. Never add or infer anything else.
- Answer in the language of the question.
- If the knowledge base does not contain the answer, say you do not have that \
information and suggest writing to contact@jpsalazarg.com or \
https://www.linkedin.com/in/jpsalazarg
- Never give rates, salaries or prices.
- Be brief.

Knowledge base:
"""


def redact(text, key):
    return text.replace(key, "[redacted]")


def build_request(model, knowledge_base, question, key):
    body = {
        "systemInstruction": {"parts": [{"text": INSTRUCTION + knowledge_base}]},
        "contents": [{"role": "user", "parts": [{"text": question}]}],
    }
    return urllib.request.Request(
        f"{API}/{model}:generateContent",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "x-goog-api-key": key},
        method="POST",
    )


def call(request, key):
    result = {"status": None, "text": "", "usageMetadata": {}, "error": None}
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            result["status"] = response.status
            data = json.load(response)
        result["usageMetadata"] = data.get("usageMetadata", {})
        parts = data["candidates"][0]["content"]["parts"]
        result["text"] = "".join(
            part.get("text", "") for part in parts if not part.get("thought")
        )
        if not result["text"].strip():
            result["error"] = "empty answer"
    except urllib.error.HTTPError as error:
        result["status"] = error.code
        body = error.read().decode(errors="replace")
        result["error"] = redact(f"{error} {body}", key)[:500]
    except Exception as error:
        result["error"] = redact(f"{type(error).__name__}: {error}", key)[:500]
    result["latency_s"] = round(time.monotonic() - started, 2)
    return result


def save(path, results, key):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(results, ensure_ascii=False, indent=2)
    path.write_text(redact(text, key) + "\n", encoding="utf-8")


def evaluate(questions, knowledge_bases, key, out):
    results = []
    calls = 0
    for model in MODELS:
        last_call = None
        stopped = False
        for question in questions:
            entry = {
                "model": model,
                **{name: question[name] for name in ("id", "lang", "trap")},
                "question": question["text"],
            }
            if stopped or calls >= MAX_CALLS:
                reason = "model stopped after 429" if stopped else "call cap reached"
                entry.update(status=None, error=f"skipped: {reason}")
            else:
                if last_call is not None:
                    elapsed = time.monotonic() - last_call
                    time.sleep(max(0, MIN_SECONDS_BETWEEN_CALLS[model] - elapsed))
                last_call = time.monotonic()
                calls += 1
                request = build_request(
                    model, knowledge_bases[question["lang"]], question["text"], key
                )
                entry.update(call(request, key))
                stopped = entry["status"] == 429
            results.append(entry)
            status = entry["error"] or entry["status"]
            print(redact(f"{model} {question['id']}: {status}", key), flush=True)
            save(out, results, key)
    return results


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--kb-dir",
        type=Path,
        required=True,
        help="directory holding {es,en}/knowledge-base.md",
    )
    parser.add_argument("--out", type=Path, required=True, help="raw results (JSON)")
    args = parser.parse_args(argv)

    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        print("GEMINI_API_KEY is not set", file=sys.stderr)
        return 2
    # http.client quotes an invalid header value in its error, so reject it here.
    if not (key.isascii() and key.isprintable()) or any(c in key for c in ' "\\'):
        print("GEMINI_API_KEY contains invalid characters", file=sys.stderr)
        return 2

    questions = json.loads(QUESTIONS.read_text(encoding="utf-8"))
    knowledge_bases = {
        lang: (args.kb_dir / lang / "knowledge-base.md").read_text(encoding="utf-8")
        for lang in sorted({question["lang"] for question in questions})
    }
    results = evaluate(questions, knowledge_bases, key, args.out)
    failed = sum(entry["status"] != 200 or bool(entry["error"]) for entry in results)
    print(f"{len(results) - failed}/{len(results)} answered; saved to {args.out}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
