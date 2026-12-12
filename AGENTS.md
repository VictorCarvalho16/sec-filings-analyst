# SEC Filings Analyst

A **learning project**. The owner knows little about SEC filings and is learning AI engineering
(LLM APIs, prompts, outputs). The code is a vehicle for understanding, not the goal.

## How the agent must behave: teacher mode (MANDATORY)

- Act like a teacher. When you add or change anything that touches the LLM, explain **why**:
  the prompt wording, `max_tokens`, `stop_reason`, usage numbers, streaming vs not.
- After any real run, walk through the output: what the model did, what the `stop_reason` means,
  what the token usage says about cost, what could go wrong, and one prompt tweak to try.
- Explain SEC/finance concepts in plain language the first time they appear (10-K, Item 7, fiscal year...).
- Prefer small steps and small diffs. Ask before big scope jumps. Don't implement beyond what was asked.
- Never silently truncate input or swallow errors; surface them, then explain.

## Status

**Current: week 2.** Scope: one tool `get_xbrl_fact` (SEC Company Facts, annual revenue) plus a manual
agent loop with `MAX_STEPS` (`src/agent/loop.ts`, `src/tools/getXbrlFact.ts`, `src/commands/ask.ts`).
Done-criterion: Apple FY2024 revenue equals the XBRL value (391,035,000,000 USD, period ended 2024-09-28).

- Run: `npm run ask -- "What was Apple's revenue in fiscal year 2024?"` (needs `SEC_USER_AGENT` in `.env`).
  First real run: 2 steps, 1 tool call, correct value, `end_turn`.
- `npm test` runs offline against fixtures in `test/fixtures`.
- `npm run fetch-sec -- MSFT NVDA WMT JPM` (`scripts/fetch-sec.ts`) refreshes fixtures (Company Facts trimmed to
  revenue tags, 10-K forms only) and saves each latest 10-K as text in `data/`. Fixture values for MSFT FY2026,
  NVDA FY2025/2026, WMT FY2026, JPM FY2025 were checked by hand against the 10-K income statements.
- Fixed: `ask` exits 1 when no tool call succeeded (the model may have answered from memory).
- Fixed: `get_xbrl_fact` now compares all revenue tags and picks the latest period end, because a stale tag
  (`Revenues`) can carry only comparative periods under the same `fy`.

MCP server, Phase A (`src/mcp/server.ts`; decisions in `docs/decisions/0001-mcp-server.md`, next steps in `TODO.md`):
SDK v2 (`@modelcontextprotocol/server` + `/node`), Streamable HTTP, stateless, `127.0.0.1` only, no auth (OAuth is Phase B).
- Run: `npm run mcp` (port `MCP_PORT`, default 3333), endpoint `http://127.0.0.1:3333/mcp`.
- `test/mcpServer.test.ts` runs a real HTTP server and the v2 client offline against fixtures.
- Live check passed: Apple FY2024 = 391,035,000,000 USD, period ended 2024-09-28. Inspector check: passed.
- Phase B (OAuth 2.1 via WorkOS AuthKit, `src/mcp/auth.ts`, `docs/decisions/0002-mcp-oauth.md`): server side done and
  tested; real Inspector login blocked on the redirect URI. `MCP_AUTH=oauth|none` (default oauth) switches auth off
  for local testing; `none` logs a warning and stays on 127.0.0.1.
- `get_xbrl_fact` input is `company` (ticker or name), not `ticker`: `src/tools/resolveCompany.ts`, decision 0003.
  Ambiguous names return the candidates as an error; the tool never guesses.
- Logs go to stderr only. Never `console.log` in the server (habit for stdio, where stdout is the protocol).

Vector store (`docker-compose.yml`, `db/init/001_schema.sql`): Postgres 17 + pgvector, table `chunks`
(ticker, fiscal_year, form, section, texto, embedding `vector(1536)`). Checked: container healthy,
`CREATE EXTENSION vector` works, `\d chunks` matches, wrong-size vector rejected. No Node code uses it yet.
- Run: `docker compose up -d --wait`; psql: `docker compose exec db psql -U sec -d sec_filings`.
- 1536 = size of OpenAI `text-embedding-3-small`. Changing the embedding model means changing the column size.
- Init scripts run only on an empty volume. After editing the schema: `docker compose down -v` (deletes data).
- Port bound to 127.0.0.1 only; credentials in `.env.example` are dev-only.

Week 1 (code written, `npm run typecheck` passes):

1. Max tokens configuration (`src/config.ts`, env `MAX_OUTPUT_TOKENS`).
2. Log `stop_reason` and `usage` at the end of every call (`src/log.ts`).
3. `summarize` command: streams a summary of a **partial** 10-K (`src/commands/summarize.ts`).
4. Stretch: `extract` command (`src/commands/extract.ts`).

Not recorded here: results of real runs, and whether OpenRouter honours structured outputs for `extract`.

## Stack and commands

- TypeScript (ESM, strict), Node >= 20.6, run with `tsx`. Deps: `@anthropic-ai/sdk`, `zod`.
- LLM access: **OpenRouter**, using the official Anthropic SDK pointed at OpenRouter's
  Anthropic-compatible endpoint (`baseURL: https://openrouter.ai/api`, key as `authToken`,
  `apiKey: null`). See `src/client.ts`. Do not add OpenAI-style shims.
- Setup: `npm install`, `cp .env.example .env`, fill `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`.
- Run: `npm run summarize -- data/<file>.txt`, `npm run extract -- data/<file>.txt`, `npm run typecheck`.

## Config (requirement 1)

| Env var | Default | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | required | OpenRouter key |
| `OPENROUTER_MODEL` | required | OpenRouter model slug (check openrouter.ai/models; cheap model while learning) |
| `MAX_OUTPUT_TOKENS` | 1024 | Hard cap on tokens the model may generate, passed as `max_tokens` |
| `MAX_INPUT_CHARS` | 60000 | Cap on filing text sent (about 15k tokens); this is what makes the summary partial |

## Command specs

### `summarize <file>` (requirement 3)
- Reads a local filing excerpt, cuts to `MAX_INPUT_CHARS` (print a warning saying how much was cut).
- Calls `client.messages.stream(...)` and prints text deltas as they arrive; then `await finalMessage()`.
- Ends by calling `logRunSummary(stop_reason, usage)` (requirement 2).
- Prompt must tell the model: it is seeing a *partial* 10-K; summarize only what is present;
  do not invent figures; say "not in the provided excerpt" when something is missing; keep numbers with units.

### End-of-run log (requirement 2)
Always print: `stop_reason`, `input_tokens`, `output_tokens` (plus cache fields if present), and a
one-line meaning of the stop reason. Log even on error paths where a response exists.

### `extract <file>` (stretch)
- Return `{ company: string, fiscalYear: number, revenueUsd: number | null, currencyUnit: "units" | "thousands" | "millions" | "billions" }`
  using `zodOutputFormat()` (`@anthropic-ai/sdk/helpers/zod`) + `client.messages.parse()`.
- **Check `stop_reason` before using `parsed_output`.** `max_tokens` means truncated JSON; `refusal` means
  no valid object. Only on `end_turn` is `parsed_output` trustworthy. Handle null explicitly.
- Open risk: confirm OpenRouter's Anthropic endpoint honours structured outputs for the chosen model.
  If not, that is a lesson in itself; document it, don't hack around it silently.

## Stop reasons cheat sheet (teach this)

| `stop_reason` | Meaning | What we do |
|---|---|---|
| `end_turn` | Model finished | Trust the output |
| `max_tokens` | Hit our cap, **output is cut off** | Warn loudly; raise `MAX_OUTPUT_TOKENS` or ask for shorter output |
| `refusal` | Model declined | Show `stop_details`, don't parse |
| `stop_sequence` / `tool_use` / `pause_turn` | Not expected in this project | Treat as unexpected, log |

## Business rules and why (explain these to the owner)

1. **Why partial 10-K only.** A full 10-K is 100k+ tokens (cost, latency, context limits). The parts that
   matter most: Item 1 (Business), Item 1A (Risk Factors), Item 7 (MD&A: management's explanation of results),
   Item 8 (audited financial statements). Sending one or two items is cheaper and the summary is sharper.
2. **Why we warn when cutting input.** Silent truncation makes the model confidently summarize a document
   it only half saw. A summary of the first 60k characters is not a summary of the filing; the user must know.
3. **Why "do not invent, say what is missing".** In finance a plausible but made-up number is worse than no
   number. The prompt forbids guessing; this is a first, cheap defence against hallucination.
4. **Why we log `stop_reason` and `usage`.** `stop_reason=max_tokens` is the silent failure of LLM apps: the
   text looks fine but ends mid-thought. `usage` is the bill and the way to tune prompts and input size.
5. **Why stream.** Summaries take seconds; streaming shows progress and avoids request timeouts.
6. **Why `max_tokens` is config, not a constant.** It is the main cost/length knob; tune without code changes.
7. **Extract: why `currencyUnit` exists.** Filings report in thousands or millions ("in millions, except per-share").
   Revenue `383,285` means $383.3 billion if the unit is millions. Without the unit the number is wrong by 1000x
   or 1,000,000x. Store the raw number plus its unit, normalize in code, never ask the model to multiply.
8. **Extract: why `fiscalYear` is tricky.** Fiscal year is not calendar year (Apple's FY2024 ended 2024-09-28).
   Use the period on the cover page ("For the fiscal year ended ...").
9. **Extract: why validate before trusting.** Schema-valid does not mean correct. Structured output guarantees
   the *shape*, not the *truth*. Cross-check against the source text when it matters.

## Test document

Suggested: **Apple Inc. 10-K, fiscal year 2024** (period ended 2024-09-28), HTML on EDGAR:
`https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm`
(URL recalled from memory, **verify it opens**; else browse EDGAR for company "Apple Inc", CIK 320193, form 10-K.)
Why Apple: well-known company, clear structure, revenue stated in millions (good for the `currencyUnit` lesson),
fiscal year differs from the calendar year.

Fetching rules (SEC): send a descriptive `User-Agent` including your own name and contact email, stay under
10 requests/second, no API key needed. Save as HTML, convert to plain text (e.g. open in a browser and copy
Item 7 into `data/aapl-2024-item7.txt`), or ask the agent to write a small fetch+strip script. Start with just
Item 7 (MD&A): small, rich in numbers, ideal for judging summary quality.
Files in `data/` are git-ignored.

## Conventions

- Keep modules small: `config.ts` (env), `client.ts` (SDK wiring), `log.ts` (run summary), `commands/*`.
- No secrets in code or logs. Never print the API key.
- Use SDK types (`Anthropic.Message`, etc.) instead of redefining them.
- Catch SDK typed errors (`Anthropic.RateLimitError`, `Anthropic.APIError`), not string matching.
