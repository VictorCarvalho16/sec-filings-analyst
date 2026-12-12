// MCP server exposing get_xbrl_fact over Streamable HTTP, localhost only, protected by OAuth 2.1.
// Decisions and their reasons: docs/decisions/0001-mcp-server.md (server), 0002-mcp-oauth.md (auth).
import { createServer, type Server as HttpServer } from "node:http";
import { pathToFileURL } from "node:url";
import {
  McpServer,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  oauthMetadataResponse,
  originValidationResponse,
  requireBearerAuth,
  type OAuthMetadata,
  type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { loadMcpConfig, loadSecUserAgent } from "../config.js";
import { REQUIRED_SCOPE, authkitKeys, createJwtVerifier, fetchAuthServerMetadata } from "./auth.js";
import { getXbrlFact, inputSchema, outputSchema, toolDescription, type FetchJson } from "../tools/getXbrlFact.js";

// Bind to loopback only. Not configurable on purpose: exposing the server to the network is a
// deployment phase with its own decision record (0002, decision 6), not an env var to flip "just to try".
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

export type AuthOptions = {
  verifier: OAuthTokenVerifier; // checks each bearer token (src/mcp/auth.ts)
  resourceUrl: URL; // this server's public URL = the `aud` tokens must carry
  oauthMetadata: OAuthMetadata; // AuthKit's metadata, re-published for clients that look here
};

export type HttpServerOptions = {
  // Required, never defaulted: turning auth off must be written out as `auth: null` (MCP_AUTH=none),
  // so nobody gets an unprotected server by forgetting a parameter.
  auth: AuthOptions | null;
  fetchJson?: FetchJson; // SEC access; tests pass fixtures
};

export function createHttpServer({ auth, fetchJson }: HttpServerOptions): HttpServer {
  const mcp = createMcpHandler(() => createXbrlMcpServer(fetchJson), {
    onerror: (error) => log(`MCP handler error: ${error.message}`),
  });
  const oauth = auth ? createOAuthLayer(auth) : null;

  const handler = {
    fetch: async (request: Request): Promise<Response> => {
      // createMcpHandler does no Host/Origin checks by design. Without them, a web page you visit could
      // use DNS rebinding to make your browser call this local server. Reject anything not localhost.
      const rejected =
        hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
        originValidationResponse(request, localhostAllowedOrigins());
      if (rejected) return rejected;

      // Public discovery documents: no token needed, that's how a client learns where to get one.
      const metadata = oauth?.metadata(request);
      if (metadata) return metadata;

      if (new URL(request.url).pathname !== MCP_PATH) {
        return new Response(`Not found. The MCP endpoint is ${MCP_PATH}\n`, { status: 404 });
      }

      if (!oauth) return mcp.fetch(request); // MCP_AUTH=none

      const authInfo = await oauth.requireToken(request); // a Response means 401/403: send it back as is
      if (authInfo instanceof Response) {
        log(`auth refused: HTTP ${authInfo.status} ${authInfo.headers.get("www-authenticate") ?? ""}`);
        return authInfo;
      }
      return mcp.fetch(request, { authInfo });
    },
  };

  return createServer(toNodeHandler(handler, { onerror: (error) => log(`HTTP adapter error: ${error.message}`) }));
}

function createOAuthLayer(auth: AuthOptions) {
  // The URL clients are told to read when they get a 401: .../.well-known/oauth-protected-resource/mcp
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(auth.resourceUrl);
  const metadataOptions = {
    oauthMetadata: auth.oauthMetadata,
    resourceServerUrl: auth.resourceUrl,
    scopesSupported: [REQUIRED_SCOPE],
    resourceName: "SEC filings analyst (XBRL facts)",
  };
  return {
    metadata: (request: Request) => oauthMetadataResponse(request, metadataOptions),
    requireToken: requireBearerAuth({
      verifier: auth.verifier,
      requiredScopes: [REQUIRED_SCOPE], // missing scope -> 403 insufficient_scope
      resourceMetadataUrl, // advertised in WWW-Authenticate so clients can discover AuthKit
      expectedResource: auth.resourceUrl, // token audience must be THIS server
    }),
  };
}

// Logs go to stderr: a habit worth keeping, because with stdio transport stdout IS the protocol.
function log(line: string): void {
  console.error(`[mcp] ${new Date().toISOString()} ${line}`);
}

async function main(): Promise<void> {
  // Fail at startup, not on the first request, when something is missing.
  loadSecUserAgent();
  const config = loadMcpConfig();

  let auth: AuthOptions | null = null;
  if (config.auth) {
    const { issuer, resourceUrl } = config.auth;
    auth = {
      verifier: createJwtVerifier({ issuer, audience: resourceUrl.href, keys: authkitKeys(issuer) }),
      resourceUrl,
      oauthMetadata: await fetchAuthServerMetadata(issuer),
    };
  }

  const server = createHttpServer({ auth });
  server.on("error", (err) => {
    log(`server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(config.port, HOST, () => {
    log(`listening on http://${HOST}:${config.port}${MCP_PATH} (localhost only)`);
    if (config.auth) {
      log(`OAuth: issuer ${config.auth.issuer}, audience ${config.auth.resourceUrl.href}, scope ${REQUIRED_SCOPE}`);
    } else {
      log("WARNING: MCP_AUTH=none, NO AUTHENTICATION. Any process on this machine can call the tool. Local testing only.");
    }
  });
}

// Run only when started directly (npm run mcp), not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
