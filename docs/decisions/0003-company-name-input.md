# 0003: Accept a company name, not only a ticker

- **Status:** Accepted and implemented (`src/tools/resolveCompany.ts`).
- **Date:** 2026-12-12
- **Note on the reasons:** the owner chose the options; the "Why" lines were drafted from each option's upsides.

## Context

In the Inspector, calling `get_xbrl_fact` with `"APPLE"` failed: `Unknown ticker "APPLE"`. People (and models)
name companies by name, not by ticker. The SEC ticker list (`company_tickers.json`) already has each
company's registered name (`title`), so the tool can resolve names itself.

## Decisions

### 1. Input shape

| Option | Upsides | Downsides |
|---|---|---|
| **Replace `ticker` with `company`** (ticker or name) | Clear for the model: the field name says what it accepts | Changes the contract: `ask` and every MCP client use the new name |
| Keep `ticker`, accept names too | Nobody breaks | A field called "ticker" that takes names confuses the model; its old description said "Not the company name" |

**Choice:** replace `ticker` with `company`.
**Why:** The field name is part of the prompt the model reads. A name that matches what the field accepts
leads to fewer wrong calls than a name that contradicts it. The project has only two consumers today
(`ask` and the MCP server), and both share one schema, so the change is cheap now.

### 2. Ambiguous names

| Option | Upsides | Downsides |
|---|---|---|
| **Use a single match; return the candidates when several match** | Never guesses; the model sees the options and retries with a ticker (same pattern as decision 8 in 0001) | One more round trip when a name is ambiguous |
| Pick the "best" match automatically | Convenient | A wrong guess returns another company's revenue, with full confidence |

**Choice:** use a single match, otherwise return the candidates as an `isError` result.
**Why:** In finance a plausible but wrong number is worse than no number (AGENTS.md, business rule 3).
Returning the candidates costs one extra call, and the model can pick the right one with information
the tool doesn't have (the user's question).

## How matching works

1. **Ticker first**, any case (`aapl` → AAPL). Tickers are unique, so this is never ambiguous.
2. **Exact name** after normalizing: uppercase, punctuation and legal forms (`Inc`, `Corp`, `Co`, `Ltd`...)
   removed. `"Apple"` = `"Apple Inc."`.
3. **Name prefix on whole words**: `"jpmorgan"` → `JPMORGAN CHASE & CO`. `"JPMorg"` does not match.
4. Several tickers with the **same CIK** are one company (share classes, e.g. GOOGL and GOOG), not an
   ambiguity. The first one the SEC lists is used.
5. Several companies → error listing up to 10 as `TICKER (Name)` and saying "call again with the ticker".
   None → error saying to use a ticker or the SEC-registered name.

Checked against the live SEC list (10,338 entries): APPLE → AAPL, Alphabet → GOOGL, Microsoft → MSFT,
jpmorgan → JPM, Walmart → WMT, Ford → F, Bank of America → BAC, Coca Cola → KO; "General" → 8 candidates
(GE, GD, GM, GIS...); "Banana" → no match.

## Consequences

- Input field `ticker` is now `company` (string, trimmed, 1–100 chars). The output still has `ticker`, so
  callers see which company was resolved.
- The free text is only compared in memory. The SEC URL is built from the CIK in the list, never from input.
- A ticker that is also a word wins over a name search (e.g. `META`). By design: tickers are exact.
- Known limit: names the SEC registers differently from common usage (e.g. "Google" vs "Alphabet Inc.")
  don't match. The error tells the model to use the ticker, and the model usually knows it.
