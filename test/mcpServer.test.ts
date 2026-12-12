import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { OAuthMetadata } from "@modelcontextprotocol/server";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey } from "jose";
import { REQUIRED_SCOPE, createJwtVerifier } from "../src/mcp/auth.js";
import { loadMcpConfig } from "../src/config.js";
import { createHttpServer } from "../src/mcp/server.js";
import type { FetchJson } from "../src/tools/getXbrlFact.js";

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

// No network to the SEC: answer the two SEC URLs from saved files.
const fromFixtures: FetchJson = async (url) => {
  if (url.endsWith("/company_tickers.json")) return load("company-tickers.json");
  if (url.endsWith("/CIK0000320193.json")) return load("companyfacts-aapl.json");
  throw new Error(`Unexpected URL in test: ${url}`);
};

// The test plays AuthKit: its own key pair, its own issuer. No network to WorkOS either.
const ISSUER = "https://auth.test";
const oauthMetadata: OAuthMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oauth2/authorize`,
  token_endpoint: `${ISSUER}/oauth2/token`,
  response_types_supported: ["code"],
};

let signingKey: CryptoKey;
let resourceUrl: URL; // known only after the server picks a free port
let http: ReturnType<typeof createHttpServer>;

type Claims = { scope?: string; aud?: string; iss?: string; expiresIn?: string | number };
const signToken = (claims: Claims = {}, key: CryptoKey = signingKey) =>
  new SignJWT({ scope: claims.scope ?? `openid ${REQUIRED_SCOPE}`, client_id: "client_test" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? resourceUrl.href)
    .setSubject("user_test")
    .setIssuedAt()
    .setExpirationTime(claims.expiresIn ?? "5m")
    .sign(key);

const connect = async (token: string) => {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(resourceUrl, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
};

// A raw POST so we can see the HTTP status and headers the auth layer sends back.
const postMcp = (headers: Record<string, string>) =>
  new Promise<{ status?: number; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const req = request(
      resourceUrl,
      { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode, headers: res.headers });
      },
    );
    req.on("error", reject);
    req.end(body);
  });

before(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  signingKey = privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256" }] });

  // Listen first to learn the port, then build the real server on that port with the matching audience.
  const probe = (await import("node:net")).createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  resourceUrl = new URL(`http://localhost:${port}/mcp`);

  http = createHttpServer({
    auth: { verifier: createJwtVerifier({ issuer: ISSUER, audience: resourceUrl.href, keys }), resourceUrl, oauthMetadata },
    fetchJson: fromFixtures,
  });
  await new Promise<void>((resolve) => http.listen(port, "127.0.0.1", resolve));
});

after(() => {
  http.close();
});

// --- The tool, through a valid token (Phase A behaviour, now authenticated) ---

test("with a valid token: tools/list publishes get_xbrl_fact with input and output schemas", async () => {
  const client = await connect(await signToken());
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "get_xbrl_fact");
  assert.ok(tool, "get_xbrl_fact is listed");
  assert.deepEqual(tool.inputSchema.required?.slice().sort(), ["company", "fiscalYear", "metric"]);
  assert.ok(tool.outputSchema, "outputSchema is advertised");
  await client.close();
});

test("with a valid token: tools/call returns Apple FY2024 revenue as structuredContent", async () => {
  const client = await connect(await signToken());
  const result = await client.callTool({
    name: "get_xbrl_fact",
    arguments: { company: "AAPL", metric: "revenue", fiscalYear: 2024 },
  });
  assert.notEqual(result.isError, true);
  const fact = result.structuredContent as { value: number; periodEnd: string; unit: string };
  assert.equal(fact.value, 391_035_000_000);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.unit, "USD");
  await client.close();
});

test("a business failure is a tool result with isError, not a protocol error", async () => {
  const client = await connect(await signToken());
  const result = await client.callTool({
    name: "get_xbrl_fact",
    arguments: { company: "ZZZZ", metric: "revenue", fiscalYear: 2024 },
  });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /No company matches/);
  await client.close();
});

// --- OAuth: every way a request can be refused ---

test("no token: 401 with a challenge that points to our protected-resource metadata", async () => {
  const res = await postMcp({});
  assert.equal(res.status, 401);
  const challenge = String(res.headers["www-authenticate"]);
  assert.match(challenge, /^Bearer /);
  assert.match(challenge, /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test("token without the xbrl:read scope: 403 insufficient_scope", async () => {
  const res = await postMcp({ authorization: `Bearer ${await signToken({ scope: "openid profile" })}` });
  assert.equal(res.status, 403);
  assert.match(String(res.headers["www-authenticate"]), /insufficient_scope/);
});

test("token issued for another server (wrong audience): 401", async () => {
  const res = await postMcp({ authorization: `Bearer ${await signToken({ aud: "https://other-app.example/mcp" })}` });
  assert.equal(res.status, 401);
  assert.match(String(res.headers["www-authenticate"]), /invalid_token/);
});

test("token from another issuer: 401", async () => {
  const res = await postMcp({ authorization: `Bearer ${await signToken({ iss: "https://evil.example" })}` });
  assert.equal(res.status, 401);
});

test("expired token: 401", async () => {
  const res = await postMcp({ authorization: `Bearer ${await signToken({ expiresIn: Math.floor(Date.now() / 1000) - 60 })}` });
  assert.equal(res.status, 401);
  assert.match(String(res.headers["www-authenticate"]), /expired/i);
});

test("token signed with someone else's key: 401", async () => {
  const { privateKey: forgedKey } = await generateKeyPair("RS256");
  const res = await postMcp({ authorization: `Bearer ${await signToken({}, forgedKey)}` });
  assert.equal(res.status, 401);
});

test("protected-resource metadata is public and names our authorization server and scope", async () => {
  const res = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", resourceUrl));
  assert.equal(res.status, 200);
  const doc = (await res.json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
  assert.equal(doc.resource, resourceUrl.href);
  assert.deepEqual(doc.authorization_servers, [ISSUER]);
  assert.deepEqual(doc.scopes_supported, [REQUIRED_SCOPE]);
});

// --- Phase A guards still in place ---

// Uses node:http, not fetch: fetch silently drops a custom Host header (forbidden by the Fetch spec),
// so a fetch-based version of this test passes for the wrong reason without ever hitting the guard.
test("requests with a non-localhost Host header are rejected (DNS rebinding guard)", async () => {
  const res = await postMcp({ host: "evil.example", authorization: `Bearer ${await signToken()}` });
  assert.equal(res.status, 403);
  assert.equal(res.headers["www-authenticate"], undefined, "rejected by the Host guard, not by auth");
});

test("paths other than /mcp and the metadata routes are 404", async () => {
  const res = await fetch(new URL("/other", resourceUrl));
  assert.equal(res.status, 404);
});

// --- The MCP_AUTH switch ---

test("MCP_AUTH=none: /mcp works without a token, and there is no OAuth metadata", async () => {
  const open = createHttpServer({ auth: null, fetchJson: fromFixtures });
  await new Promise<void>((resolve) => open.listen(0, "127.0.0.1", resolve));
  const url = new URL(`http://localhost:${(open.address() as AddressInfo).port}/mcp`);
  try {
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(url)); // no Authorization header
    const result = await client.callTool({
      name: "get_xbrl_fact",
      arguments: { company: "AAPL", metric: "revenue", fiscalYear: 2024 },
    });
    assert.equal((result.structuredContent as { value: number }).value, 391_035_000_000);
    await client.close();

    const metadata = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", url));
    assert.equal(metadata.status, 404);
  } finally {
    open.close();
  }
});

test("loadMcpConfig: auth is ON by default and needs the AuthKit domain", () => {
  assert.throws(() => loadMcpConfig({}), /WORKOS_AUTHKIT_DOMAIN/);
  const config = loadMcpConfig({ WORKOS_AUTHKIT_DOMAIN: "https://x.authkit.app/" });
  assert.equal(config.auth?.issuer, "https://x.authkit.app");
  assert.equal(config.auth?.resourceUrl.href, "http://localhost:3333/mcp");
});

test("loadMcpConfig: MCP_AUTH=none turns auth off; a typo is an error, not 'off'", () => {
  assert.equal(loadMcpConfig({ MCP_AUTH: "none" }).auth, null);
  assert.throws(() => loadMcpConfig({ MCP_AUTH: "off" }), /MCP_AUTH/);
});

test("over MCP, a company name works: \"APPLE\" resolves to AAPL", async () => {
  const client = await connect(await signToken());
  const result = await client.callTool({
    name: "get_xbrl_fact",
    arguments: { company: "APPLE", metric: "revenue", fiscalYear: 2024 },
  });
  assert.notEqual(result.isError, true);
  assert.equal((result.structuredContent as { ticker: string }).ticker, "AAPL");
  await client.close();
});
