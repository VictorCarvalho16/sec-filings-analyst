import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Config } from "../config.js";
import { createClient } from "../client.js";
import { logRunSummary } from "../log.js";

// The shape we want back. .describe() text is sent to the model as part of the schema,
// so it works like extra prompt instructions attached to each field.
const FilingFacts = z.object({
  company: z.string().describe("Company name as written on the cover page"),
  fiscalYear: z
    .number()
    .describe('Year of the "fiscal year ended" date on the cover page (not the calendar year of filing)'),
  revenueUsd: z
    .number()
    .nullable()
    .describe("Total net sales/revenue for the fiscal year, EXACTLY as printed (do not multiply). null if not in the excerpt"),
  currencyUnit: z
    .enum(["units", "thousands", "millions", "billions"])
    .describe('The unit the filing states its figures in, e.g. "in millions" -> "millions"'),
});

// Business rule 7: we normalize in code, never ask the model to multiply.
const MULTIPLIER = { units: 1, thousands: 1e3, millions: 1e6, billions: 1e9 } as const;

// STRETCH: `extract <file>` returns { company, fiscalYear, revenueUsd, currencyUnit }
// via zodOutputFormat() + messages.parse().
export async function extract(filePath: string, config: Config): Promise<void> {
  const full = await readFile(filePath, "utf8");

  // Same rule as summarize: never cut silently.
  const text = full.slice(0, config.maxInputChars);
  if (full.length > config.maxInputChars) {
    console.error(
      `WARNING: input cut from ${full.length} to ${config.maxInputChars} characters ` +
        `(${full.length - config.maxInputChars} NOT sent). Facts located after the cut (often revenue) will come back null.`,
    );
  }

  const client = createClient(config);

  try {
    // parse() = create() + automatic JSON parsing/validation against our zod schema.
    // Not streamed: the answer is a tiny JSON object, and we need the complete object anyway.
    const message = await client.messages.parse({
      model: config.model,
      max_tokens: config.maxOutputTokens,
      system:
        "You extract facts from an EXCERPT of a 10-K annual report. Use only what is in the excerpt. " +
        "Never guess: if revenue is not present, return null for revenueUsd.",
      messages: [{ role: "user", content: `<excerpt>\n${text}\n</excerpt>` }],
      output_config: { format: zodOutputFormat(FilingFacts) },
    });

    logRunSummary(message.stop_reason, message.usage);

    // CHECK stop_reason BEFORE touching parsed_output (AGENTS.md rule).
    if (message.stop_reason === "max_tokens") {
      throw new Error("Output truncated (max_tokens): the JSON is incomplete. Raise MAX_OUTPUT_TOKENS.");
    }
    if (message.stop_reason === "refusal") {
      throw new Error(`Model refused. stop_details: ${JSON.stringify(message.stop_details)}`);
    }
    if (message.stop_reason !== "end_turn") {
      throw new Error(`Unexpected stop_reason: ${message.stop_reason}`);
    }
    // end_turn, but parsing can still have produced nothing: handle null explicitly.
    if (message.parsed_output === null) {
      throw new Error("stop_reason was end_turn but parsed_output is null (response did not match the schema).");
    }

    const facts = message.parsed_output;
    console.log(JSON.stringify(facts, null, 2));
    if (facts.revenueUsd === null) {
      console.log("revenueUsd: null (not found in the excerpt)");
    } else {
      const usd = facts.revenueUsd * MULTIPLIER[facts.currencyUnit];
      console.log(
        `Normalized revenue: ${usd.toLocaleString("en-US")} USD ` +
          `(${facts.revenueUsd} x ${MULTIPLIER[facts.currencyUnit]} for "${facts.currencyUnit}")`,
      );
    }
    console.error("Reminder: schema-valid is not the same as correct. Check the numbers against the filing.");
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      throw new Error(`Rate limited (HTTP 429). Wait and retry. ${err.message}`);
    }
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error(`Authentication failed: check OPENROUTER_API_KEY. ${err.message}`);
    }
    if (err instanceof Anthropic.APIError) {
      throw new Error(
        `API error (HTTP ${err.status ?? "?"}): ${err.message}. ` +
          `If this mentions output_config/format, OpenRouter or this model may not support structured outputs.`,
      );
    }
    throw err;
  }
}
