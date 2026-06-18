import { Elysia, t } from "elysia";

const COMMAND = process.env.COMMAND_URL ?? "http://localhost:3001";
const QUERY = process.env.QUERY_URL ?? "http://localhost:3002";

const app = new Elysia()
  .get("/health", async () => {
    try {
      const [cmd, qry] = await Promise.all([
        fetch(`${COMMAND}/health`).then(r => r.json()).catch(() => "unreachable"),
        fetch(`${QUERY}/health`).then(r => r.json()).catch(() => "unreachable"),
      ]);
      return { gateway: "healthy", command: cmd, query: qry };
    } catch {
      return { gateway: "degraded" };
    }
  })

  // Write path → Command Service
  .post("/orders/buy", proxyTo(COMMAND))
  .post("/orders/sell", proxyTo(COMMAND))
  .post("/orders/limit", proxyTo(COMMAND))
  .get("/orderbook/:assetId", proxyTo(COMMAND))
  .get("/wallet/:userId", proxyTo(COMMAND))

  // Read path → Query Service
  .get("/trades", proxyTo(QUERY))
  .get("/trades/:id", proxyTo(QUERY))
  .get("/users/:userId/portfolio", proxyTo(QUERY))
  .get("/leaderboard", proxyTo(QUERY))
  .get("/reconciliation", proxyTo(QUERY))

  .listen(3000);

function proxyTo(baseUrl: string) {
  return async ({ request, params }: { request: Request; params: Record<string, string> }) => {
    let url = `${baseUrl}${new URL(request.url).pathname}`;
    const res = await fetch(url, {
      method: request.method,
      headers: request.headers,
      body: request.method !== "GET" ? await request.text() : undefined,
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

console.log("🌐 CQRS Gateway running at http://localhost:3000");
