import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "../config.js";
import { createClient } from "../client.js";
import { logRunSummary } from "../log.js";

// The system prompt is where we set the rules of the game (see business rule 3 in AGENTS.md).
// Each sentence exists for a reason:
const SYSTEM_PROMPT = [
  // Tell the model what it is looking at, so it does not pretend to know the whole filing.
  "You are a financial analyst assistant. You will receive an EXCERPT of a company's 10-K annual report filed with the SEC.",
  "It is a PARTIAL document: summarize only what is present in the excerpt.",
  // Cheap first defence against hallucination: a made-up number is worse than no number.
  "Do not invent figures, facts, or context from memory. If something a reader would expect is missing, say \"not in the provided excerpt\".",
  // Filings say "in millions" / "in thousands"; a bare number is useless without its unit.
  "Always keep numbers with their units and periods (for example \"$391.0 billion in fiscal 2024\"); if the excerpt states a reporting unit, respect it.",
  "Format: 1 short overview paragraph, then 5-8 bullet points with the key points and figures.",
].join("\n");

// Requirement 3: `summarize <file>` streams a summary of a PARTIAL 10-K to stdout.
export async function summarize(filePath: string, config: Config): Promise<void> {
  const full = await readFile(filePath, "utf8");

  // Never cut silently (business rule 2): tell the user exactly how much the model will NOT see.
  const text = full.slice(0, config.maxInputChars);
  if (full.length > config.maxInputChars) {
    const cut = full.length - config.maxInputChars;
    console.error(
      `WARNING: input cut from ${full.length} to ${config.maxInputChars} characters ` +
        `(${cut} characters, ${((cut / full.length) * 100).toFixed(0)}%, NOT sent to the model). ` +
        `The summary covers only the beginning of the file.`,
    );
  }

  const client = createClient(config);

  try {
    // stream() instead of create(): text shows up as it is generated (business rule 5).
    const stream = client.messages.stream({
      model: config.model,
      max_tokens: config.maxOutputTokens, // hard cap on generated tokens (business rule 6)
      system: SYSTEM_PROMPT,
      messages: [
        { role: "user", content: `Summarize this 10-K excerpt:\n\n<excerpt>\n${text}\n</excerpt>` },
      ],
    });

    stream.on("text", (delta) => process.stdout.write(delta));

    // finalMessage() waits for the stream to end and returns the full Message,
    // which is where stop_reason and usage live (deltas alone do not have them).
    const message = await stream.finalMessage();
    process.stdout.write("\n");
    logRunSummary(message.stop_reason, message.usage);
  } catch (err) {
    // Surface typed SDK errors, never string-match (project convention).
    if (err instanceof Anthropic.RateLimitError) {
      throw new Error(`Rate limited by OpenRouter/provider (HTTP 429). Wait and retry. ${err.message}`);
    }
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error(`Authentication failed: check OPENROUTER_API_KEY. ${err.message}`);
    }
    if (err instanceof Anthropic.APIError) {
      throw new Error(`API error (HTTP ${err.status ?? "?"}): ${err.message}`);
    }
    throw err;
  }
}
