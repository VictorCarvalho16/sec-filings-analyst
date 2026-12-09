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

// Apple's real shape: the FY2024 10-K still lists the OLD tag "Revenues" with fy=2024,
// but only for a comparative period that ended in 2022. The current tag holds the real FY2024 value.
test("a stale tag with an older period must not beat the tag with the latest period", async () => {
  const entry = (start: string, end: string, val: number) => ({
    start, end, val, accn: "0000320193-24-000123", fy: 2024, form: "10-K", filed: "2024-11-01",
  });
  const facts = {
    entityName: "Apple Inc.",
    facts: {
      "us-gaap": {
        Revenues: { units: { USD: [entry("2021-09-26", "2022-09-24", 394_328_000_000)] } },
        RevenueFromContractWithCustomerExcludingAssessedTax: {
          units: { USD: [entry("2023-10-01", "2024-09-28", 391_035_000_000)] },
        },
      },
    },
  };
  const fetchJson: FetchJson = async (url) =>
    url.endsWith("/company_tickers.json") ? load("company-tickers.json") : facts;

  const fact = await getXbrlFact({ ticker: "AAPL", metric: "revenue", fiscalYear: 2024 }, fetchJson);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.value, 391_035_000_000);
});
