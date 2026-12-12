import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { loadSecUserAgent } from "../config.js";
import { resolveCompany } from "./resolveCompany.js";

// The schema is used twice: sent to the model as JSON Schema, and used to check what it sends back.
// Exported so the MCP server (src/mcp/server.ts) publishes the exact same contract.
export const inputSchema = z.strictObject({
  // Free text, but bounded. It is only compared against the SEC list in memory, never put in a URL
  // (the URL uses the CIK from the list), so free text cannot reach the SEC as-is.
  company: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe(
      'The company: its stock ticker (e.g. "AAPL") or its name (e.g. "Apple" or "Apple Inc."). ' +
        "If a name matches several companies, the tool returns the candidates; call again with one ticker.",
    ),
  metric: z.enum(["revenue"]).describe("Which figure to look up. Only revenue is supported."),
  fiscalYear: z
    .int()
    .min(2009)
    .max(2100)
    .describe("The company's fiscal year as named in its 10-K, e.g. 2024."),
});

const { $schema: _, ...jsonSchema } = z.toJSONSchema(inputSchema);

// What a successful lookup returns. The MCP server advertises it as `outputSchema`, and
// getXbrlFact() is typed from it, so the code and the published contract cannot drift apart.
export const outputSchema = z.object({
  ticker: z.string(),
  entityName: z.string(),
  metric: z.enum(["revenue"]),
  fiscalYear: z.int(),
  value: z.number().describe("Whole US dollars, not thousands or millions."),
  unit: z.literal("USD"),
  concept: z.string().describe("The us-gaap XBRL tag the value came from."),
  periodStart: z.string(),
  periodEnd: z.string(),
  form: z.string(),
  filed: z.string(),
  accessionNumber: z.string().describe("SEC id of the source filing."),
});
export type XbrlFact = z.infer<typeof outputSchema>;

export const toolDescription =
  "Look up one annual figure that a US public company reported to the SEC, from the XBRL data " +
  "of its 10-K annual report. Use it whenever the answer needs a company's revenue for a given " +
  "fiscal year; do not answer such figures from memory. Returns the value in whole US dollars " +
  "(not thousands or millions), the period it covers and the source filing. A fiscal year can " +
  "differ from the calendar year. Annual figures only, no quarters.";

export const getXbrlFactTool: Anthropic.Tool = {
  name: "get_xbrl_fact",
  description: toolDescription,
  input_schema: jsonSchema as Anthropic.Tool.InputSchema,
};

// Companies tag the same idea differently. "Revenues" is the total, so it goes first.
const CONCEPTS = {
  revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"],
} as const;

const tickersSchema = z.record(z.string(), z.object({ cik_str: z.number(), ticker: z.string(), title: z.string() }));

const entrySchema = z.object({
  start: z.string(),
  end: z.string(),
  val: z.number(),
  accn: z.string(),
  fy: z.number().nullable(),
  form: z.string(),
  filed: z.string(),
});

const factsSchema = z.object({
  entityName: z.string(),
  facts: z.object({
    "us-gaap": z.record(z.string(), z.object({ units: z.record(z.string(), z.array(z.unknown())) })),
  }),
});

export type FetchJson = (url: string) => Promise<unknown>;

const fetchFromSec: FetchJson = async (url) => {
  const res = await fetch(url, {
    headers: { "User-Agent": loadSecUserAgent() },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`SEC request failed: HTTP ${res.status} for ${url}`);
  return res.json();
};

const isFullYear = (e: z.infer<typeof entrySchema>) => {
  const days = (Date.parse(e.end) - Date.parse(e.start)) / 86_400_000;
  return days > 350 && days < 380; // fiscal years are 52 or 53 weeks, or 12 months
};

export async function getXbrlFact(rawInput: unknown, fetchJson: FetchJson = fetchFromSec): Promise<XbrlFact> {
  const { company: query, metric, fiscalYear } = inputSchema.parse(rawInput);

  const tickers = tickersSchema.parse(await fetchJson("https://www.sec.gov/files/company_tickers.json"));
  const company = resolveCompany(query, Object.values(tickers)); // throws on no match or ambiguity
  const symbol = company.ticker;

  const cik = String(company.cik).padStart(10, "0");
  const data = factsSchema.parse(
    await fetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`),
  );

  // Look at EVERY tag before choosing. A company may keep an old tag alive with only
  // comparative (older) periods, so "first tag with data" can return the wrong year.
  const candidates = CONCEPTS[metric].flatMap((concept, priority) => {
    const raw = data.facts["us-gaap"][concept]?.units["USD"] ?? [];
    // `fy` is the year of the FILING, which also repeats earlier years for comparison.
    return z
      .array(z.looseObject({ form: z.string() }))
      .parse(raw)
      .filter((e) => e.form === "10-K" || e.form === "10-K/A")
      .map((e) => entrySchema.parse(e))
      .filter((e) => e.fy === fiscalYear && isFullYear(e))
      .map((e) => ({ e, concept, priority }));
  });
  // Latest period end wins; then the later filing (amendments); then the tag order in CONCEPTS.
  candidates.sort(
    (a, b) => b.e.end.localeCompare(a.e.end) || b.e.filed.localeCompare(a.e.filed) || a.priority - b.priority,
  );

  const [pick] = candidates;
  if (pick) {
    const { e: best, concept } = pick;
    return {
      ticker: symbol,
      entityName: data.entityName,
      metric,
      fiscalYear,
      value: best.val,
      unit: "USD",
      concept,
      periodStart: best.start,
      periodEnd: best.end,
      form: best.form,
      filed: best.filed,
      accessionNumber: best.accn,
    };
  }
  throw new Error(`No annual ${metric} found for ${symbol} in fiscal year ${fiscalYear}.`);
}
