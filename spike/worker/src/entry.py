import hmac
import json

from fastapi import FastAPI, HTTPException, Request
from workers import asgi, fetch

MODEL = "gemini-3.5-flash-lite"
ENDPOINT = (
    f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
)
QUESTION = "Reply with one short sentence: what is a serverless function?"

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "version": "spike"}


@app.get("/gemini-check")
async def gemini_check(request: Request) -> dict:
    env = request.scope["env"]
    expected = str(getattr(env, "SPIKE_TOKEN", "") or "")
    provided = request.headers.get("x-spike-token", "")
    if not expected or not hmac.compare_digest(provided.encode(), expected.encode()):
        raise HTTPException(status_code=403)

    api_key = str(getattr(env, "GEMINI_API_KEY", "") or "")
    if not api_key:
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY is not set")

    result = {"model": MODEL, "status": 0, "text": "", "usage": {}}
    try:
        response = await fetch(
            ENDPOINT,
            method="POST",
            headers={"content-type": "application/json", "x-goog-api-key": api_key},
            body=json.dumps({"contents": [{"parts": [{"text": QUESTION}]}]}),
        )
        result["status"] = response.status
        if response.status == 200:
            data = await response.json()
            parts = data["candidates"][0]["content"]["parts"]
            result["text"] = "".join(
                part.get("text", "") for part in parts if not part.get("thought")
            )
            result["usage"] = data.get("usageMetadata", {})
    except Exception as error:
        print(f"Gemini check failed: {type(error).__name__}")
    return result


Default = asgi.entrypoint(app)
