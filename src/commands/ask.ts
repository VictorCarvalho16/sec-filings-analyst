import Anthropic from "@anthropic-ai/sdk";
import { runAgent } from "../agent/loop.js";
import { createClient } from "../client.js";
import { loadSecUserAgent, type Config } from "../config.js";

export async function ask(question: string, config: Config): Promise<void> {
  loadSecUserAgent(); // fail before paying for a model call that cannot succeed
  const client = createClient(config);

  const result = await runAgent({
    createMessage: async (params) => {
      try {
        return await client.messages.create(params);
      } catch (err) {
        if (err instanceof Anthropic.APIError) {
          throw new Error(`API error (HTTP ${err.status ?? "?"}): ${err.message}`);
        }
        throw err;
      }
    },
    model: config.model,
    maxTokens: config.maxOutputTokens,
    maxSteps: config.maxSteps,
    question,
  });

  if (result.text) console.log(`\n${result.text}`);
  console.error(
    `\n--- agent ---\noutcome: ${result.outcome}  steps: ${result.steps}  ` +
      `tool calls: ${result.toolCalls}  tool errors: ${result.toolErrors}`,
  );
  if (result.outcome === "max_steps") {
    console.error(`FAILED: MAX_STEPS (${config.maxSteps}) reached while the model still wanted tools. No final answer.`);
  } else if (result.outcome === "max_tokens") {
    console.error("FAILED: MAX_OUTPUT_TOKENS reached. The answer is cut off or missing.");
  } else if (result.toolCalls === result.toolErrors) {
    // end_turn only means the model stopped talking, not that the answer is grounded in data.
    console.error("FAILED: no tool call succeeded. Any figure in the answer is unverified (likely from memory).");
    process.exitCode = 1;
  }
  if (result.outcome !== "end_turn") process.exitCode = 1;
}
