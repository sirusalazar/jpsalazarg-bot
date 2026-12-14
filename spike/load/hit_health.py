"""Send sequential requests to a Worker's /health and report each result."""

import argparse
import sys
import time
import urllib.error
import urllib.request

USER_AGENT = "jpsalazarg-bot-spike/1.0"


def hit(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            status, headers, body = response.status, response.headers, b""
    except urllib.error.HTTPError as error:
        status, headers, body = error.code, error.headers, error.read(2000)
    except OSError as error:
        status, headers, body = None, {}, type(error).__name__.encode()
    latency_ms = round((time.monotonic() - started) * 1000)
    note = body.decode(errors="replace").strip().replace("\n", " ")[:80]
    return status, latency_ms, headers.get("cf-ray", "-"), note


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="Worker base URL")
    parser.add_argument("--count", type=int, default=20)
    args = parser.parse_args(argv)

    url = args.url.rstrip("/") + "/health"
    failures = 0
    print("| # | status | latency_ms | cf-ray | note |")
    print("| --- | --- | --- | --- | --- |")
    for number in range(1, args.count + 1):
        status, latency_ms, ray, note = hit(url)
        failures += status != 200
        print(f"| {number} | {status or 'ERR'} | {latency_ms} | {ray} | {note} |")
    print(f"\n{args.count - failures}/{args.count} returned 200")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
