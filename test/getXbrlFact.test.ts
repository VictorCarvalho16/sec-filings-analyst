import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getXbrlFact, type FetchJson } from "../src/tools/getXbrlFact.js";

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

// No network: answer the SEC URLs from saved files (made by `npm run fetch-sec`).
const factsByCik: Record<string, string> = {
  "0000320193": "companyfacts-aapl.json",
  "0000789019": "companyfacts-msft.json",
  "0001045810": "companyfacts-nvda.json",
  "0000104169": "companyfacts-wmt.json",
  "0000019617": "companyfacts-jpm.json",
};
const fromFixtures: FetchJson = async (url) => {
  if (url.endsWith("/company_tickers.json")) return load("company-tickers.json");
  const file = factsByCik[url.match(/CIK(\d{10})\.json$/)?.[1] ?? ""];
  if (file) return load(file);
  throw new Error(`Unexpected URL in test: ${url}`);
};

const ask = (input: object) => getXbrlFact(input, fromFixtures);

test("Apple FY2024 revenue is the XBRL value, not a comparative year", async () => {
  const fact = await ask({ company: "aapl", metric: "revenue", fiscalYear: 2024 });
  assert.equal(fact.value, 391_035_000_000);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.concept, "RevenueFromContractWithCustomerExcludingAssessedTax");
});

test("unknown company is an error", async () => {
  await assert.rejects(ask({ company: "ZZZZ", metric: "revenue", fiscalYear: 2024 }), /No company matches/);
});

test("a year with no data is an error", async () => {
  await assert.rejects(ask({ company: "AAPL", metric: "revenue", fiscalYear: 2012 }), /No annual revenue/);
});

test("input outside the schema is rejected", async () => {
  await assert.rejects(ask({ company: "AAPL", metric: "profit", fiscalYear: 2024 }), /metric/);
  await assert.rejects(ask({ company: "AAPL", metric: "revenue", fiscalYear: "2024" }), /fiscalYear/);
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

  const fact = await getXbrlFact({ company: "AAPL", metric: "revenue", fiscalYear: 2024 }, fetchJson);
  assert.equal(fact.periodEnd, "2024-09-28");
  assert.equal(fact.value, 391_035_000_000);
});

// Values checked by hand against each 10-K's income statement (reported in millions there).
// Each company teaches a different fiscal-year shape.
const cases = [
  // Fiscal year ends June 30.
  { ticker: "MSFT", fiscalYear: 2026, value: 331_839_000_000, periodEnd: "2026-06-30" },
  // Fiscal year ends late January, so "FY2026" is almost all of calendar 2025.
  { ticker: "NVDA", fiscalYear: 2026, value: 215_938_000_000, periodEnd: "2026-01-25" },
  { ticker: "NVDA", fiscalYear: 2025, value: 130_497_000_000, periodEnd: "2025-01-26" },
  // Fiscal year ends January 31.
  { ticker: "WMT", fiscalYear: 2026, value: 713_163_000_000, periodEnd: "2026-01-31" },
  // Bank, calendar year. "Total net revenue" in the filing.
  { ticker: "JPM", fiscalYear: 2025, value: 182_447_000_000, periodEnd: "2025-12-31" },
];

for (const c of cases) {
  test(`${c.ticker} FY${c.fiscalYear} revenue matches the 10-K`, async () => {
    const fact = await ask({ company: c.ticker, metric: "revenue", fiscalYear: c.fiscalYear });
    assert.equal(fact.value, c.value);
    assert.equal(fact.periodEnd, c.periodEnd);
  });
}

test("a company name resolves to the same fact as its ticker", async () => {
  for (const company of ["Apple", "apple inc.", "APPLE"]) {
    const fact = await ask({ company, metric: "revenue", fiscalYear: 2024 });
    assert.equal(fact.ticker, "AAPL");
    assert.equal(fact.value, 391_035_000_000);
  }
});
