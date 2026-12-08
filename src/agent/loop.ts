import Anthropic from "@anthropic-ai/sdk";
import { logRunSummary } from "../log.js";
import { getXbrlFact, getXbrlFactTool } from "../tools/getXbrlFact.js";

const SYSTEM_PROMPT = [
  "You answer questions about figures that US public companies report to the SEC.",
  `Get every figure from the ${getXbrlFactTool.name} tool, never from memory.`,
  // Without this, a model that gets an error often "helps" by recalling a number.
  "If the tool returns an error, either fix the arguments and try again, or say you could not get the figure. Do not supply a number yourself.",
  "In your answer, give the exact value in US dollars, the period end date and the source filing.",
].join("\n");

export type AgentOptions = {
  createMessage: (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;
  runTool?: (input: unknown) => Promise<unknown>;
  model: string;
  maxTokens: number;
  maxSteps: number;
  question: string;
};

export type AgentResult = {
  // The last stop_reason, or "max_steps" when OUR limit ended the loop.
  outcome: Anthropic.Message["stop_reason"] | "max_steps";
  text: string;
  steps: number;
  toolCalls: number;
  toolErrors: number;
};

export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const { createMessage, runTool = getXbrlFact, model, maxTokens, maxSteps, question } = options;
  // The API keeps no memory: we own the conversation and resend ALL of it on every step.
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  let toolCalls = 0;
  let toolErrors = 0;

  for (let step = 1; step <= maxSteps; step++) {
    console.error(`\n=== step ${step} of ${maxSteps} ===`);
    // create(), not stream(): we need the complete message before we can act on it.
    const message = await createMessage({
      model,
      max_tokens: maxTokens, // applies to EACH step, not to the whole run
      system: SYSTEM_PROMPT,
      tools: [getXbrlFactTool],
      messages,
    });

    for (const block of message.content) console.error(`block: ${JSON.stringify(block)}`);
    logRunSummary(message.stop_reason, message.usage);

    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (message.stop_reason !== "tool_use") {
      // Includes max_tokens: a cut-off tool_use block is never executed.
      return { outcome: message.stop_reason, text, steps: step, toolCalls, toolErrors };
    }

    const requests = message.content.filter((b) => b.type === "tool_use");
    if (requests.length === 0) throw new Error('stop_reason is "tool_use" but there is no tool_use block.');

    // Echo the assistant turn back unchanged, so each tool_result has a request to match.
    messages.push({ role: "assistant", content: message.content });

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const request of requests) {
      toolCalls++;
      let result: Anthropic.ToolResultBlockParam;
      try {
        if (request.name !== getXbrlFactTool.name) throw new Error(`Unknown tool "${request.name}".`);
        const fact = await runTool(request.input);
        result = { type: "tool_result", tool_use_id: request.id, content: JSON.stringify(fact) };
      } catch (err) {
        // Not swallowed: shown to the human here AND sent to the model with is_error.
        toolErrors++;
        const reason = err instanceof Error ? err.message : String(err);
        console.error(`TOOL ERROR (${request.name}): ${reason}`);
        result = { type: "tool_result", tool_use_id: request.id, content: reason, is_error: true };
      }
      console.error(`sending: ${JSON.stringify(result)}`);
      results.push(result);
    }
    // Tool results go in a "user" message, all of them together.
    messages.push({ role: "user", content: results });
  }

  return { outcome: "max_steps", text: "", steps: maxSteps, toolCalls, toolErrors };
}
