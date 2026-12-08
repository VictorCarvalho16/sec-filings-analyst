import type Anthropic from "@anthropic-ai/sdk";

// Requirement 2: at the end of every call, log stop_reason and usage.
// We reuse the SDK's own types instead of redefining them.
type StopReason = Anthropic.Message["stop_reason"]; // can be null (e.g. no response finished)
type Usage = Pick<
  Anthropic.Usage,
  "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens"
>;

// One-line meaning for each stop reason (see the cheat sheet in AGENTS.md).
function explainStopReason(reason: StopReason): string {
  switch (reason) {
    case "end_turn":
      return "OK: the model finished on its own. Output is complete.";
    case "max_tokens":
      return "WARNING: hit MAX_OUTPUT_TOKENS, the output is CUT OFF. Raise the cap or ask for a shorter answer.";
    case "refusal":
      return "The model declined to answer. Do not parse or trust the output.";
    case "model_context_window_exceeded":
      return "WARNING: the input plus output did not fit the model's context window. Output may be cut off.";
    case "tool_use":
      return "The model is asking us to run a tool (normal in `ask`). The answer is not finished.";
    case "stop_sequence":
    case "pause_turn":
      return "UNEXPECTED: this project sets no stop sequences or server tools. Investigate.";
    case null:
      return "UNEXPECTED: no stop_reason (no complete response). Investigate.";
  }
}

export function logRunSummary(stopReason: StopReason, usage: Usage): void {
  const lines = [
    "",
    "--- run summary ---",
    `stop_reason:   ${stopReason ?? "null"}`,
    `meaning:       ${explainStopReason(stopReason)}`,
    `input_tokens:  ${usage.input_tokens}`,
    `output_tokens: ${usage.output_tokens}`,
  ];
  // Cache fields only appear when prompt caching is in play; print them only if present.
  if (usage.cache_creation_input_tokens != null) {
    lines.push(`cache_creation_input_tokens: ${usage.cache_creation_input_tokens}`);
  }
  if (usage.cache_read_input_tokens != null) {
    lines.push(`cache_read_input_tokens:     ${usage.cache_read_input_tokens}`);
  }
  // OpenRouter may add the price in USD to usage; it is not part of the SDK type.
  const { cost } = usage as Usage & { cost?: unknown };
  if (typeof cost === "number") lines.push(`cost_usd:      ${cost}`);
  // stderr so the summary never mixes into the streamed text if someone redirects stdout to a file.
  console.error(lines.join("\n"));
}
