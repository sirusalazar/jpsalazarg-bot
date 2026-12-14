from urllib.parse import urlsplit

from workers import Response, WorkerEntrypoint


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        if request.method == "GET" and urlsplit(request.url).path == "/health":
            return Response(
                '{"status":"ok","version":"spike"}',
                headers={"content-type": "application/json"},
            )
        return Response("Not found", status=404)
