import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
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

// Real HTTP server on a random free port (0), real MCP client: this tests the protocol, not just the function.
const http = createHttpServer(fromFixtures);
let url: URL;
let client: Client;

before(async () => {
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  url = new URL(`http://localhost:${(http.address() as AddressInfo).port}/mcp`);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(url));
});

after(async () => {
  await client.close();
  http.close();
});

test("tools/list publishes get_xbrl_fact with input and output schemas", async () => {
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "get_xbrl_fact");
  assert.ok(tool, "get_xbrl_fact is listed");
  assert.deepEqual(tool.inputSchema.required?.slice().sort(), ["fiscalYear", "metric", "ticker"]);
  assert.ok(tool.outputSchema, "outputSchema is advertised");
});

test("tools/call returns Apple FY2024 revenue as structuredContent", async () => {
  const result = await client.callTool({
    name: "get_xbrl_fact",
    arguments: { ticker: "AAPL", metric: "revenue", fiscalYear: 2024 },
  });
  assert.notEqual(result.isError, true);
  const fact = result.structuredContent as { value: number; periodEnd: string; unit: string };
  assert.equal(fact.value, 391_035_000_000);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.unit, "USD");
});

test("a business failure is a tool result with isError, not a protocol error", async () => {
  const result = await client.callTool({
    name: "get_xbrl_fact",
    arguments: { ticker: "ZZZZ", metric: "revenue", fiscalYear: 2024 },
  });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /Unknown ticker/);
});

// Uses node:http, not fetch: fetch silently drops a custom Host header (forbidden by the Fetch spec),
// so a fetch-based version of this test passes for the wrong reason without ever hitting the guard.
test("requests with a non-localhost Host header are rejected (DNS rebinding guard)", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { host: "evil.example", "content-type": "application/json", accept: "application/json, text/event-stream" },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
  assert.equal(status, 403);
});

test("paths other than /mcp are 404", async () => {
  const res = await fetch(new URL("/other", url));
  assert.equal(res.status, 404);
});
