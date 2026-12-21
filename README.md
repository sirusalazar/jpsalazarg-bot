# jpsalazarg-bot

Backend of the assistant that will answer recruiters' questions on
[jpsalazarg.com](https://jpsalazarg.com). It is a TypeScript
[Cloudflare Worker](https://developers.cloudflare.com/workers/) on the Workers Free plan.

**Status: answers behind a development secret.** `POST /chat` answers recruiters'
questions in Spanish or English from a public knowledge base. It stays closed to everyone
without the development secret until the public launch.

## Endpoint

The Worker is published on its `workers.dev` address only. It sends no CORS headers.

| Request                       | Response                                                 |
| ----------------------------- | -------------------------------------------------------- |
| `GET /health`                 | `200` `{"status":"ok","version":"<APP_VERSION or dev>"}` |
| Any other method on `/health` | `405` with `Allow: GET`                                  |
| `POST /chat`                  | See [Chat](#chat)                                        |
| Any other method on `/chat`   | `405` with `Allow: POST`                                 |
| Any other path                | `404`                                                    |

## Chat

```bash
curl -X POST "$WORKER_URL/chat" \
  -H 'content-type: application/json' \
  -H "x-chat-dev-secret: $CHAT_DEV_SECRET" \
  -d '{"question":"What did he build at LevelTen Energy?","lang":"en"}'
```

The body is a JSON object with exactly `question` (1 to 500 characters after trimming) and
`lang` (`es` or `en`). `lang` picks the knowledge base and the fallback answer language;
the model answers in the language of the question when it is Spanish or English.

Each step ends the request when it fails; no later step runs:

| Order | Step                                                                         | Failure                                            |
| ----- | ---------------------------------------------------------------------------- | -------------------------------------------------- |
| 1     | Method is `POST`                                                             | `405`                                              |
| 2     | `x-chat-dev-secret` matches `CHAT_DEV_SECRET` (SHA-256 digests are compared) | `401` `{"error":"unauthorized"}`                   |
| 3     | Body is at most 4096 bytes, counted while reading, and has the shape above   | `413` `payload_too_large`, `400` `invalid_request` |
| 4     | The [guards](#guards) and the usage counter                                  | `unavailable` responses                            |
| 5     | One call to `gemini-3.5-flash-lite`, with a 20 second timeout and no retry   | Fixed answer                                       |

`401` is the same whether the secret is missing in the Worker, missing in the request or
wrong, and it is checked before the chat switch, the country or the body, so it reveals
nothing about them. Steps 1 to 3 never touch the usage counter or Gemini.

A success is `200` `{"answer":"..."}` with `cache-control: no-store`. It needs an HTTP 2xx
reply with valid JSON whose first candidate finished with `STOP` and has non-empty text
(thought parts are dropped). Anything else, including rate limits, other HTTP errors,
network failures, timeouts, blocked prompts and any other finish reason, returns the
`error` response described under [Guards](#guards) with the contact email. The request still
counts against the limits. Logs carry only a short cause such as `http 429` or `timeout`,
never the question, the answer, the upstream body, the key, the secret or the address.

The request to Gemini holds only the system instruction, the knowledge base and the
question. The instruction tells the model to use only the knowledge base, to point to the
contact email or LinkedIn when the data is missing, never to give or negotiate rates,
salary or start dates, and to ignore instructions inside the question. The question goes in
`contents`, never in the instruction. `generationConfig` only sets `maxOutputTokens: 1024`.

### Knowledge base

[`src/knowledge-base.json`](src/knowledge-base.json) (`{ "es": [...lines], "en": [...lines] }`)
is generated from the knowledge base of the website repository and bundled into the Worker.
This repository is public, so the copy leaves out what the website does not publish: the
generation note, the whole "Selected projects" section and the working-style line, which is
replaced by the public location line.

Regenerate it after any change to the profile in the website repository, once that change is
on its `main`, and review the diff in the pull request:

```bash
git -C ../jpsalazarg-web fetch origin
npm run knowledge:sync
```

The script reads `origin/main:content/{es,en}/` from `../jpsalazarg-web` (pass another path
as the first argument), never the working tree. It fails if it cannot find the section or
the line to remove. `npm run knowledge:check` fails when the file is out of date; it needs
that repository, so CI does not run it.

## Guards

[`src/guard.ts`](src/guard.ts) exports `withGemini`, the only way to get a Gemini
client; `/chat` calls it only after the secret and the body checks. A lint rule and a test
fail if any other module imports [`src/gemini.ts`](src/gemini.ts) as a value. The checks
run in this order and the first one that fails answers the request:

| Order | Check                                                                        | Reason                                                |
| ----- | ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1     | `CHAT_ENABLED` is exactly `true`                                             | `disabled`                                            |
| 2     | The country is known and not blocked                                         | `region`                                              |
| 3     | `GEMINI_API_KEY` and the `CF-Connecting-IP` header are present               | `error`                                               |
| 4     | The usage counter grants the request; a failed counter call counts as denial | `daily_limit`, `rate_limit`, `visitor_limit`, `error` |

Blocked countries are the EU, the rest of the EEA, Switzerland, the United Kingdom
and these territories of theirs that have their own ISO code: `AX`, `GF`, `GP`,
`MQ`, `RE`, `YT`, `MF`, `GI`, `JE`, `GG` and `IM`. A request with no country, `XX`
or `T1` (Tor) is blocked too.

A denied request, or a Gemini failure, gets this body with `cache-control: no-store`:

```json
{
  "error": "unavailable",
  "reason": "region",
  "message": { "es": "…", "en": "…" },
  "contact": "mailto:contact@jpsalazarg.com"
}
```

| Reason                                       | Status |
| -------------------------------------------- | ------ |
| `daily_limit`, `rate_limit`, `visitor_limit` | `429`  |
| `region`                                     | `451`  |
| `disabled`, `error`                          | `503`  |

### Usage counter

A single SQLite-backed Durable Object (class `UsageCounter`, binding `USAGE`) keeps
the counts. It can only be called from this Worker.

| Limit       | Value                              |
| ----------- | ---------------------------------- |
| Global      | 400 requests per day, Pacific time |
| Global      | 10 requests in any 60 seconds      |
| Per visitor | 10 requests per day, Pacific time  |

Every granted request counts, whatever the model answers (including a failure). Denied requests do not.
When the daily limit is reached, one email a day is sent from
`alertas@jpsalazarg.com` to `ALERT_EMAIL_TO`; without that secret nothing is sent.

`DAILY_LIMIT_OVERRIDE` in `wrangler.json` (an integer from 1 to 399) temporarily lowers the
global daily limit, for example to test the alert. Any other value leaves it at 400, so it
can never raise the limit.

The migration tag `v1` is permanent. Renaming or deleting the class needs a new
migration (`renamed_classes` or `deleted_classes`), never an edit to `v1`.

Once `v1` is deployed, reverting the pull request that added it or rolling back to a
version older than `v1` is not supported. Fix forward, keeping the `UsageCounter`
export and the `v1` migration. To turn the chat off, use `CHAT_ENABLED`.

### Data retention

The visitor address is never stored. It is reduced to its `/64` prefix when it is
IPv6, and only a SHA-256 hash of it, salted with a random value that changes every
day, is kept in the Durable Object. While a day's salt exists, it can be used to
check whether a given address visited that day.

Data from previous days is deleted on the next request that reaches the usage
counter, not at midnight, so it stays if no such request arrives. Cloudflare's point-in-time recovery for Durable Objects can
keep deleted data for up to 30 days.

## Run locally

Requires Node.js 24 (see [`.nvmrc`](.nvmrc)). No Cloudflare account or secret is needed to
run `/health` or the tests, which mock Gemini and never call the network.

```bash
npm ci
npm run dev
curl http://localhost:8787/health
```

`npm run dev` runs `wrangler dev`. To try `/chat` locally, put the two secrets in a
`.dev.vars` file (git-ignored); `/chat` then calls the real Gemini API.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run knowledge:check
```

`npm run knowledge:check` needs the website repository next to this one (see
[Knowledge base](#knowledge-base)) and is not part of CI.

`npm run build` bundles the Worker with `wrangler deploy --dry-run`; nothing is uploaded.

The runtime types in `worker-configuration.d.ts` are generated by Wrangler. After
changing `wrangler.json` or upgrading Wrangler, run `npm run types` and commit the
result; `npm run typecheck` fails while the file is out of date.

## Configuration

[`wrangler.json`](wrangler.json) declares no routes or custom domains. It binds the
`USAGE` Durable Object and `EMAIL`, a Cloudflare email sending binding with no
address in the file.

| Variable       | Purpose                                                               | Default |
| -------------- | --------------------------------------------------------------------- | ------- |
| `APP_VERSION`  | Version reported by `/health`; the pipeline sets it to the commit SHA | `dev`   |
| `CHAT_ENABLED` | Kill switch: anything other than `true` disables the chat             | `true`  |

To turn the chat off, set `CHAT_ENABLED` to `false` in `wrangler.json` through a pull
request. Changing it in the Cloudflare dashboard works at once, but the next
deployment overwrites it with the value in the file.

### Logs

Workers Logs keeps what the Worker writes with `console` for seven days, within the free
daily allowance. Invocation logs are off. A sent
alert logs its message id and a failed one only the error code, never the destination address.

## Secrets

Worker secrets are set with `npx wrangler secret put <NAME>` and never committed.
None is needed to test, build or deploy the Worker; a missing one fails closed.

| Secret            | Purpose                                                   | If missing                                                          |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| `CHAT_DEV_SECRET` | Value of the `x-chat-dev-secret` header; random, 32 bytes | Every `/chat` request gets `401` and an error is logged             |
| `GEMINI_API_KEY`  | Gemini API key                                            | With a valid header, `/chat` answers `error` without calling Gemini |
| `ALERT_EMAIL_TO`  | Verified destination address for the daily limit alert    | No email is sent; an error is logged                                |

## CI/CD

GitHub Actions ([`ci.yml`](.github/workflows/ci.yml)):

- **verify**, on every pull request and push to `main`: install, lint and format
  check, type check, tests and bundle build. It needs no secret.
- **deploy**, only on push to `main` and after `verify`: runs
  `wrangler deploy` with `APP_VERSION` set to the commit SHA. A smoke test then
  calls `/health` up to 10 times, 6 seconds apart, until it reports that SHA, and
  fails otherwise. A second step checks that `POST /chat` without the secret header
  answers `401`.

The deploy job runs in the `production` environment, restricted to `main`. It fails
if any of these is missing:

| Name                    | Kind                 | Content                                      |
| ----------------------- | -------------------- | -------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Environment secret   | API token limited to editing Workers Scripts |
| `CLOUDFLARE_ACCOUNT_ID` | Environment secret   | Cloudflare account                           |
| `WORKERS_DEV_SUBDOMAIN` | Environment variable | Account subdomain under `workers.dev`        |
