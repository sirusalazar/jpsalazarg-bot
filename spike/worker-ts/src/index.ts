export default {
  fetch(request: Request): Response {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return Response.json({ status: "ok", version: "spike" });
    }
    return new Response("Not found", { status: 404 });
  },
};
