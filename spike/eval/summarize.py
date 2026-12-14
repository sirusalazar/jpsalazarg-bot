"""Turn the raw evaluation JSON into Markdown tables."""

import argparse
import json
from pathlib import Path
from statistics import mean

METRICS = ("promptTokenCount", "candidatesTokenCount", "totalTokenCount", "latency_s")
EXCERPT_LENGTH = 200


def cell(text, limit=EXCERPT_LENGTH):
    return " ".join(text.split())[:limit].replace("|", "\\|")


def metric(entry, name):
    source = entry if name == "latency_s" else entry.get("usageMetadata", {})
    return source.get(name)


def stats(values):
    if not values:
        return "-"
    return f"{min(values):g} / {round(mean(values), 2):g} / {max(values):g}"


def answers_table(results):
    lines = [
        "| Model | Question | Trap | Status | Invents? | Right language? "
        "| Points to contact? | Excerpt |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for entry in results:
        excerpt = entry.get("error") or entry.get("text") or ""
        lines.append(
            f"| {entry['model']} | {entry['id']} | {'yes' if entry['trap'] else 'no'} "
            f"| {entry['status'] or '-'} |  |  |  "
            f"| {cell(excerpt)} |"
        )
    return "\n".join(lines)


def stats_table(results):
    lines = [
        "| Model | Lang | Answered | Prompt tokens | Output tokens "
        "| Total tokens | Latency (s) |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    groups = {}
    for entry in results:
        groups.setdefault((entry["model"], entry["lang"]), []).append(entry)
    for (model, lang), entries in groups.items():
        answered = [e for e in entries if e["status"] == 200 and not e.get("error")]
        columns = [
            stats([metric(e, name) for e in answered if metric(e, name) is not None])
            for name in METRICS
        ]
        lines.append(
            f"| {model} | {lang} | {len(answered)}/{len(entries)} | "
            + " | ".join(columns)
            + " |"
        )
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("raw", type=Path, help="JSON written by run_eval.py")
    args = parser.parse_args(argv)

    results = json.loads(args.raw.read_text(encoding="utf-8"))
    print(answers_table(results))
    print("\nTokens and latency as min / mean / max.\n")
    print(stats_table(results))


if __name__ == "__main__":
    main()
