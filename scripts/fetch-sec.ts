// Download SEC data for a few tickers, for offline tests and local experiments.
//
//   npm run fetch-sec -- MSFT NVDA WMT JPM
//
// For each ticker it writes:
//   test/fixtures/companyfacts-<ticker>.json  XBRL facts, trimmed to revenue tags in 10-K filings (committed)
//   data/<ticker>-10k-<period end>.txt        latest 10-K as plain text (git-ignored)
// and adds the ticker to test/fixtures/company-tickers.json.
//
// SEC rules: descriptive User-Agent (SEC_USER_AGENT in .env), under 10 requests/second.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { loadSecUserAgent } from "../src/config.js";

// The tags get_xbrl_fact reads, plus the one banks use for total revenue (kept to study later).
const KEEP_TAGS = ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense"];

const root = new URL("../", import.meta.url);
const userAgent = loadSecUserAgent();

// One request at a time with a pause: about 4 requests/second, well under the SEC limit.
async function get(url: string): Promise<Response> {
  await sleep(250);
  const res = await fetch(url, { headers: { "User-Agent": userAgent }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

type Ticker = { cik_str: number; ticker: string; title: string };
type Recent = { form: string[]; accessionNumber: string[]; primaryDocument: string[]; reportDate: string[] };
type Facts = { cik: number; entityName: string; facts: Record<string, Record<string, { units: Record<string, { form: string }[]> }>> };

// Crude HTML -> text. Good enough to feed a model; tables lose their layout.
function htmlToText(html: string): string {
  return html
    .replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, "") // hidden inline-XBRL block, not visible text
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|div|tr|li|h\d|table)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&#8217;|&rsquo;/g, "’")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const symbols = process.argv.slice(2).map((s) => s.toUpperCase());
if (symbols.length === 0) throw new Error("Usage: npm run fetch-sec -- TICKER [TICKER...]");

const all = Object.values((await (await get("https://www.sec.gov/files/company_tickers.json")).json()) as Record<string, Ticker>);
const tickersPath = new URL("test/fixtures/company-tickers.json", root);
const fixtureTickers = JSON.parse(readFileSync(tickersPath, "utf8")) as Record<string, Ticker>;
mkdirSync(new URL("data/", root), { recursive: true });

for (const symbol of symbols) {
  const company = all.find((c) => c.ticker === symbol);
  if (!company) {
    console.error(`${symbol}: not in the SEC ticker list, skipped`);
    continue;
  }
  const cik = String(company.cik_str).padStart(10, "0");

  // 1. XBRL facts, trimmed: the full file is several MB; tests only need revenue tags from 10-Ks.
  const facts = (await (await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)).json()) as Facts;
  const gaap = facts.facts["us-gaap"] ?? {};
  const kept: Facts["facts"][string] = {};
  for (const [tag, { units }] of Object.entries(gaap)) {
    if (!KEEP_TAGS.includes(tag) || !units["USD"]) continue;
    const usd = units["USD"].filter((e) => e.form === "10-K" || e.form === "10-K/A");
    if (usd.length > 0) kept[tag] = { units: { USD: usd } };
  }
  const fixture = { cik: facts.cik, entityName: facts.entityName, facts: { "us-gaap": kept } };
  const fixtureFile = `test/fixtures/companyfacts-${symbol.toLowerCase()}.json`;
  writeFileSync(new URL(fixtureFile, root), JSON.stringify(fixture, null, 1) + "\n");
  console.error(`${symbol}: ${fixtureFile} (tags: ${Object.keys(kept).join(", ") || "none!"})`);

  if (!Object.values(fixtureTickers).some((t) => t.ticker === symbol)) {
    fixtureTickers[String(Object.keys(fixtureTickers).length)] = company;
  }

  // 2. Latest 10-K document, as text.
  const subs = (await (await get(`https://data.sec.gov/submissions/CIK${cik}.json`)).json()) as { filings: { recent: Recent } };
  const r = subs.filings.recent;
  const i = r.form.indexOf("10-K"); // newest first
  if (i < 0) {
    console.error(`${symbol}: no 10-K in recent filings, document skipped`);
    continue;
  }
  const accn = r.accessionNumber[i]!;
  const docUrl = `https://www.sec.gov/Archives/edgar/data/${company.cik_str}/${accn.replaceAll("-", "")}/${r.primaryDocument[i]}`;
  const text = htmlToText(await (await get(docUrl)).text());
  const dataFile = `data/${symbol.toLowerCase()}-10k-${r.reportDate[i]}.txt`;
  writeFileSync(new URL(dataFile, root), text + "\n");
  console.error(`${symbol}: ${dataFile} (${text.length.toLocaleString()} chars) from ${docUrl}`);
}

writeFileSync(tickersPath, JSON.stringify(fixtureTickers) + "\n");
