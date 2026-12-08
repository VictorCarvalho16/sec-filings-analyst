import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { runAgent, type AgentOptions } from "../src/agent/loop.js";

// A scripted "model": returns the given replies in order. No network, no cost.
function script(...replies: [Anthropic.Message["stop_reason"], object[]][]) {
  const seen: Anthropic.MessageParam[][] = [];
  const createMessage: AgentOptions["createMessage"] = async (params) => {
    seen.push([...params.messages]);
    const [stop_reason, content] = replies[Math.min(seen.length, replies.length) - 1]!;
    return { stop_reason, content, usage: { input_tokens: 1, output_tokens: 1 } } as Anthropic.Message;
  };
  return { seen, createMessage };
}

const call = { type: "tool_use", id: "t1", name: "get_xbrl_fact", input: {} };
const answer = { type: "text", text: "done" };
const base = { model: "fake", maxTokens: 100, maxSteps: 3, question: "q", runTool: async () => ({ value: 1 }) };

test("runs the tool, sends the result as a user message, stops on end_turn", async () => {
  const model = script(["tool_use", [call]], ["end_turn", [answer]]);
  const result = await runAgent({ ...base, createMessage: model.createMessage });
  assert.deepEqual([result.outcome, result.steps, result.text], ["end_turn", 2, "done"]);
  assert.deepEqual(model.seen[1]![2], {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "t1", content: '{"value":1}' }],
  });
});

test("a tool error reaches the model with is_error and is counted", async () => {
  const model = script(["tool_use", [call]], ["end_turn", [answer]]);
  const runTool = async () => {
    throw new Error("boom");
  };
  const result = await runAgent({ ...base, runTool, createMessage: model.createMessage });
  assert.equal(result.toolErrors, 1);
  assert.deepEqual(model.seen[1]![2]!.content, [
    { type: "tool_result", tool_use_id: "t1", content: "boom", is_error: true },
  ]);
});

test("max_tokens ends the loop without running a cut-off tool call", async () => {
  const model = script(["max_tokens", [call]]);
  const result = await runAgent({ ...base, createMessage: model.createMessage });
  assert.deepEqual([result.outcome, result.toolCalls], ["max_tokens", 0]);
});

test("stops at MAX_STEPS when the model keeps asking for tools", async () => {
  const model = script(["tool_use", [call]]);
  const result = await runAgent({ ...base, createMessage: model.createMessage });
  assert.deepEqual([result.outcome, model.seen.length], ["max_steps", 3]);
});
