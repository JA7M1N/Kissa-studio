import { createServer, type Server } from "node:http";

/**
 * GET /healthz for the platform's health check: 200 once queues are registered and the
 * database answers, 503 otherwise (including while shutting down).
 */
export function startHealthServer(port: number, check: () => Promise<boolean>): Server {
  const server = createServer(async (req, res) => {
    if (req.url !== "/healthz") {
      res.writeHead(404).end();
      return;
    }
    const ok = await check().catch(() => false);
    res.writeHead(ok ? 200 : 503, { "Content-Type": "application/json" }).end(JSON.stringify({ ok }));
  });
  server.listen(port);
  return server;
}
