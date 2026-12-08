import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getXbrlFact, type FetchJson } from "../src/tools/getXbrlFact.js";

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

// No network: answer the two SEC URLs from saved files.
const fromFixtures: FetchJson = async (url) => {
  if (url.endsWith("/company_tickers.json")) return load("company-tickers.json");
  if (url.endsWith("/CIK0000320193.json")) return load("companyfacts-aapl.json");
  throw new Error(`Unexpected URL in test: ${url}`);
};

const ask = (input: object) => getXbrlFact(input, fromFixtures);

test("Apple FY2024 revenue is the XBRL value, not a comparative year", async () => {
  const fact = await ask({ ticker: "aapl", metric: "revenue", fiscalYear: 2024 });
  assert.equal(fact.value, 391_035_000_000);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.concept, "RevenueFromContractWithCustomerExcludingAssessedTax");
});

test("unknown ticker is an error", async () => {
  await assert.rejects(ask({ ticker: "ZZZZ", metric: "revenue", fiscalYear: 2024 }), /Unknown ticker/);
});

test("a year with no data is an error", async () => {
  await assert.rejects(ask({ ticker: "AAPL", metric: "revenue", fiscalYear: 2012 }), /No annual revenue/);
});

test("input outside the schema is rejected", async () => {
  await assert.rejects(ask({ ticker: "AAPL", metric: "profit", fiscalYear: 2024 }), /metric/);
  await assert.rejects(ask({ ticker: "AAPL", metric: "revenue", fiscalYear: "2024" }), /fiscalYear/);
});
