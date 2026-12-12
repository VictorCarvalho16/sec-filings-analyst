// Turns free text ("AAPL", "apple", "Apple Inc.") into ONE company from the SEC ticker list.
// Decisions: docs/decisions/0003-company-name-input.md. Pure function: no network, easy to test.

export type TickerEntry = { cik_str: number; ticker: string; title: string };
export type Company = { cik: number; ticker: string; title: string };

// Legal-form words that people leave out: "Apple" should equal "Apple Inc.".
const SUFFIXES = new Set(["INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED", "PLC", "LLC", "LP", "THE"]);

// "Apple Inc." -> "APPLE"; "JPMorgan Chase & Co" -> "JPMORGAN CHASE". Punctuation and legal forms removed.
export function normalizeName(name: string): string {
  return name
    .toUpperCase()
    .replace(/&/g, " ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !SUFFIXES.has(w))
    .join(" ");
}

const MAX_LISTED = 10;

export function resolveCompany(query: string, entries: TickerEntry[]): Company {
  const q = query.trim();

  // 1. A ticker always wins: it is unique and exact. Checked first so "META" is the ticker, not a name search.
  const byTicker = entries.find((e) => e.ticker.toUpperCase() === q.toUpperCase());
  if (byTicker) return toCompany(byTicker);

  const wanted = normalizeName(q);
  if (!wanted) throw new Error(`"${query}" is not a usable company name or ticker.`);

  // 2. Exact name (after normalizing): "apple" == "Apple Inc.".
  const exact = uniqueByCik(entries.filter((e) => normalizeName(e.title) === wanted));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) throw ambiguous(query, exact);

  // 3. Name starting with the query, on word boundaries: "jpmorgan" -> "JPMORGAN CHASE".
  // Never a guess: one match is used, several are returned for the caller to choose (decision 2a).
  const partial = uniqueByCik(entries.filter((e) => `${normalizeName(e.title)} `.startsWith(`${wanted} `)));
  if (partial.length === 1) return partial[0]!;
  if (partial.length > 1) throw ambiguous(query, partial);

  throw new Error(
    `No company matches "${query}" in the SEC ticker list. Use the stock ticker (e.g. AAPL) ` +
      `or the company name as registered with the SEC (e.g. "Apple Inc.").`,
  );
}

// One company can have several tickers (share classes, e.g. GOOGL and GOOG). Same CIK = same company,
// so that is NOT an ambiguity. Keep the first ticker the SEC lists (the list is ordered by market value).
function uniqueByCik(matches: TickerEntry[]): Company[] {
  const seen = new Map<number, Company>();
  for (const e of matches) if (!seen.has(e.cik_str)) seen.set(e.cik_str, toCompany(e));
  return [...seen.values()];
}

function toCompany(e: TickerEntry): Company {
  return { cik: e.cik_str, ticker: e.ticker, title: e.title };
}

// The message is written for the MODEL: it lists the options and says exactly what to do next.
function ambiguous(query: string, matches: Company[]): Error {
  const listed = matches.slice(0, MAX_LISTED).map((c) => `${c.ticker} (${c.title})`).join(", ");
  const more = matches.length > MAX_LISTED ? `, and ${matches.length - MAX_LISTED} more` : "";
  return new Error(
    `"${query}" matches ${matches.length} companies: ${listed}${more}. ` +
      `Call again with the ticker of the one you mean.`,
  );
}
