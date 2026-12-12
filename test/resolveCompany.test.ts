import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeName, resolveCompany, type TickerEntry } from "../src/tools/resolveCompany.js";

// A small slice shaped like the real SEC list, with the hard cases in it.
const LIST: TickerEntry[] = [
  { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
  { cik_str: 1652044, ticker: "GOOGL", title: "Alphabet Inc." },
  { cik_str: 1652044, ticker: "GOOG", title: "Alphabet Inc." }, // same company, second share class
  { cik_str: 1326801, ticker: "META", title: "Meta Platforms, Inc." },
  { cik_str: 19617, ticker: "JPM", title: "JPMORGAN CHASE & CO" },
  { cik_str: 1418121, ticker: "APLE", title: "Apple Hospitality REIT, Inc." },
  { cik_str: 9999901, ticker: "GENA", title: "General Alpha Corp" },
  { cik_str: 9999902, ticker: "GENB", title: "General Beta Corp" },
];

const ticker = (q: string) => resolveCompany(q, LIST).ticker;

test("a ticker matches in any case", () => {
  assert.equal(ticker("AAPL"), "AAPL");
  assert.equal(ticker("aapl"), "AAPL");
  assert.equal(ticker("  jpm "), "JPM");
});

test("an exact name matches, with or without the legal form and in any case", () => {
  assert.equal(ticker("APPLE"), "AAPL");
  assert.equal(ticker("apple inc."), "AAPL");
  assert.equal(ticker("Apple, Inc"), "AAPL");
  assert.equal(ticker("JPMorgan Chase & Co."), "JPM");
});

test("an exact name wins over a longer name that starts the same way", () => {
  // "Apple" also starts "Apple Hospitality REIT", but "Apple Inc." is an EXACT match after normalizing.
  assert.equal(ticker("Apple"), "AAPL");
});

test("a unique name prefix matches on word boundaries", () => {
  assert.equal(ticker("jpmorgan"), "JPM");
  assert.equal(ticker("Apple Hospitality"), "APLE");
  assert.throws(() => resolveCompany("JPMorg", LIST), /No company matches/); // not a whole word
});

test("several share classes of one company are not an ambiguity", () => {
  assert.equal(ticker("Alphabet"), "GOOGL");
});

test("several companies: an error that lists the candidates and says what to do", () => {
  assert.throws(
    () => resolveCompany("General", LIST),
    (err: Error) =>
      /matches 2 companies: GENA \(General Alpha Corp\), GENB \(General Beta Corp\)/.test(err.message) &&
      /Call again with the ticker/.test(err.message),
  );
});

test("no match: an error that says to use a ticker or the SEC name", () => {
  assert.throws(() => resolveCompany("Banana Republic", LIST), /No company matches "Banana Republic".*ticker/);
});

test("only legal-form words is not a usable query", () => {
  assert.throws(() => resolveCompany("Inc.", LIST), /not a usable/);
});

test("normalizeName drops punctuation and legal forms", () => {
  assert.equal(normalizeName("Meta Platforms, Inc."), "META PLATFORMS");
  assert.equal(normalizeName("JPMORGAN CHASE & CO"), "JPMORGAN CHASE");
});
