# Spike: bot on Cloudflare Workers

Throwaway code to answer two questions before building the bot: does a FastAPI
Python Worker fit in the Workers Free plan, and do Gemini Flash-Lite and Gemma
answer from the knowledge base without making things up. It is not meant to be
merged or reused.

Requires [uv](https://docs.astral.sh/uv/) and Node. Run the commands from the
repository root unless stated otherwise.

## Worker (`worker/`)

| Endpoint | Behaviour |
| --- | --- |
| `GET /health` | `{"status":"ok","version":"spike"}` |
| `GET /gemini-check` | One fixed question to `gemini-3.5-flash-lite`. Needs the `x-spike-token` header equal to the `SPIKE_TOKEN` secret; answers 403 otherwise. `status` is the status Gemini returned, `0` if the call failed. |

```bash
cd spike/worker
uv run pywrangler dev
curl http://localhost:8787/health
uv run pywrangler deploy --dry-run   # package size
uv run pywrangler deploy
```

Secrets (`SPIKE_TOKEN` first, then `GEMINI_API_KEY`) are set with
`npx wrangler secret put <NAME>`. Delete the Worker when done:
`npx wrangler delete jpsalazarg-bot-spike`.

## Comparison Workers (`worker-ts/`, `worker-py-bare/`)

`GET /health` only, to compare upload size, startup and CPU time against the
FastAPI Worker: one in TypeScript with no framework and one in Python with no
dependencies. Run `npx wrangler deploy` from `worker-ts/` and
`uv run pywrangler deploy` from `worker-py-bare/`.

## Load check (`load/`)

Sequential requests to `/health`; prints status, latency and `cf-ray`, and exits
with 1 unless every response is 200.

```bash
uv run --no-project --python 3.13 spike/load/hit_health.py https://<worker-url>
```

## Model evaluation (`eval/`)

Twelve questions (Spanish and English, four of them about things the knowledge
base does not contain) for two models: 24 calls at most, spaced per model, no
retries, and a 429 stops the affected model. It reads `GEMINI_API_KEY` from the
environment.

```bash
uv run --no-project --python 3.13 spike/eval/run_eval.py \
  --kb-dir ../jpsalazarg-web/content --out ../.pipeline/PORT-56/eval-raw.json
uv run --no-project --python 3.13 spike/eval/summarize.py ../.pipeline/PORT-56/eval-raw.json
```
