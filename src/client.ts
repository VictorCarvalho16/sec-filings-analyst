import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.js";

// We keep the official Anthropic SDK and point it at OpenRouter's
// Anthropic-compatible endpoint. OpenRouter docs: base URL https://openrouter.ai/api,
// key sent as a bearer token (authToken), and ANTHROPIC_API_KEY must be empty.
export function createClient(config: Config): Anthropic {
  return new Anthropic({
    apiKey: null,
    authToken: config.apiKey,
    baseURL: "https://openrouter.ai/api",
  });
}
