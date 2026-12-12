// MCP server exposing get_xbrl_fact over Streamable HTTP. Phase A: localhost only, no auth.
// Decisions and their reasons: docs/decisions/0001-mcp-server.md
import { createServer, type Server as HttpServer } from "node:http";
import { pathToFileURL } from "node:url";
import {
  McpServer,
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { loadSecUserAgent } from "../config.js";
import { getXbrlFact, inputSchema, outputSchema, toolDescription, type FetchJson } from "../tools/getXbrlFact.js";

// Decision 6, Phase A: bind to loopback only. Not configurable on purpose: exposing the server
// to the network is a Phase B change (OAuth), not an env var someone flips "just to try".
const HOST = "127.0.0.1";
const MCP_PATH = "/mcp";

// One fresh McpServer per HTTP request (decision 5: stateless). Nothing is shared between calls.
// `fetchJson` is injectable so tests run offline against fixtures, like test/getXbrlFact.test.ts.
export function createXbrlMcpServer(fetchJson?: FetchJson): McpServer {
  const server = new McpServer({ name: "sec-filings-analyst", version: "0.1.0" });

  server.registerTool(
    "get_xbrl_fact",
    {
      title: "SEC XBRL annual fact",
      description: toolDescription,
      inputSchema, // same zod schema the `ask` loop uses: one contract, two consumers
      outputSchema, // decision 7: clients get a typed object, validated by the SDK before sending
      annotations: { readOnlyHint: true, openWorldHint: true }, // reads only; talks to an outside service (SEC)
    },
    async (args) => {
      const started = Date.now();
      try {
        const fact = await getXbrlFact(args, fetchJson);
        log(`get_xbrl_fact ${fact.ticker} FY${fact.fiscalYear} ok in ${Date.now() - started}ms`);
        // `content` is the text copy for clients that ignore structuredContent.
        return {
          structuredContent: fact,
          content: [{ type: "text", text: JSON.stringify(fact) }],
        };
      } catch (err) {
        // Decision 8: a business failure is a tool RESULT with isError, so the model can read it and retry.
        // Our error messages name the ticker/year/HTTP status only; never the User-Agent or a stack trace.
        const message = err instanceof Error ? err.message : String(err);
        log(`get_xbrl_fact failed in ${Date.now() - started}ms: ${message}`);
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    },
  );

  return server;
}

export function createHttpServer(fetchJson?: FetchJson): HttpServer {
  const mcp = createMcpHandler(() => createXbrlMcpServer(fetchJson), {
    onerror: (error) => log(`MCP handler error: ${error.message}`),
  });

  // createMcpHandler does no Host/Origin checks by design. Without them, a web page you visit could
  // use DNS rebinding to make your browser call this local server. Reject anything not localhost.
  const guarded = {
    fetch: async (request: Request) =>
      hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
      originValidationResponse(request, localhostAllowedOrigins()) ??
      mcp.fetch(request),
  };
  const nodeHandler = toNodeHandler(guarded, { onerror: (error) => log(`HTTP adapter error: ${error.message}`) });

  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== MCP_PATH) {
      res.writeHead(404, { "content-type": "text/plain" }).end(`Not found. The MCP endpoint is ${MCP_PATH}\n`);
      return;
    }
    void nodeHandler(req, res);
  });
}

// Logs go to stderr: a habit worth keeping, because with stdio transport stdout IS the protocol.
function log(line: string): void {
  console.error(`[mcp] ${new Date().toISOString()} ${line}`);
}

async function main(): Promise<void> {
  loadSecUserAgent(); // fail at startup, not on the first tool call, if SEC_USER_AGENT is missing
  const port = Number(process.env.MCP_PORT ?? 3333);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid MCP_PORT: ${process.env.MCP_PORT}`);

  const server = createHttpServer();
  server.on("error", (err) => {
    log(`server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, HOST, () => log(`listening on http://${HOST}:${port}${MCP_PATH} (localhost only, no auth)`));
}

// Run only when started directly (npm run mcp), not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
