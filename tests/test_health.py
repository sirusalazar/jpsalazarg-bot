import pytest
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_ok(monkeypatch):
    monkeypatch.delenv("APP_VERSION", raising=False)

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": "dev"}


def test_health_reports_app_version(monkeypatch):
    monkeypatch.setenv("APP_VERSION", "abc123")

    response = client.get("/health")

    assert response.json() == {"status": "ok", "version": "abc123"}


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_docs_disabled(path):
    assert client.get(path).status_code == 404
