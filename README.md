# jpsalazarg-bot

Backend of the assistant that will answer recruiters' questions on
[jpsalazarg.com](https://jpsalazarg.com).

**Status: private.** This is the service skeleton: a FastAPI app with a health
endpoint, deployed to Cloud Run behind IAM. It does not call any AI model yet and
accepts no anonymous requests.

| Endpoint | Response |
| --- | --- |
| `GET /health` | `{"status":"ok","version":"<APP_VERSION or dev>"}` |

The interactive docs and the OpenAPI schema are disabled.

## Run locally

Requires Python 3.13.

```bash
python3.13 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8080
curl http://localhost:8080/health
```

Checks:

```bash
ruff check .
ruff format --check .
pytest -q
```

With Docker:

```bash
docker build -t jpsalazarg-bot .
docker run --rm -p 8080:8080 jpsalazarg-bot
```

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `APP_VERSION` | Version reported by `/health`; the pipeline sets it to the commit SHA | `dev` |
| `PORT` | Port the container listens on; Cloud Run sets it | `8080` |

## CI/CD

GitHub Actions ([`ci.yml`](.github/workflows/ci.yml)):

- **verify**, on every pull request and push to `main`: lint, format check, tests
  and container build.
- **deploy**, only on push to `main`: pushes the image, tagged with the commit SHA,
  to Artifact Registry and deploys it to Cloud Run with no unauthenticated access,
  zero minimum instances, one maximum instance (per revision and for the whole
  service), 1 CPU, 512 MiB, a 30 s timeout and a dedicated runtime service account with no roles. A smoke test then requires the
  deployed version to match the commit and an anonymous request to be rejected
  with 403.

GitHub authenticates to Google Cloud with Workload Identity Federation, so there are
no service account keys. The deploy job reads these repository variables and is
skipped while `GCP_WIF_PROVIDER` is not set:

| Variable | Content |
| --- | --- |
| `GCP_WIF_PROVIDER` | Resource name of the Workload Identity provider |
| `GCP_PROJECT_ID` | Google Cloud project |
| `GCP_REGION` | Region of Cloud Run and Artifact Registry |
| `GCP_DEPLOYER_SA` | Service account used by the pipeline |
| `GCP_RUNTIME_SA` | Service account the service runs as |

The Artifact Registry repository and the Cloud Run service are both named
`jpsalazarg-bot`.
