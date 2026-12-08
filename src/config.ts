import { z } from "zod";

// Single place where env vars become typed config. Fail fast on bad values.
const schema = z.object({
  OPENROUTER_API_KEY: z.string().min(1, "OPENROUTER_API_KEY is required"),
  OPENROUTER_MODEL: z.string().min(1, "OPENROUTER_MODEL is required (see .env.example)"),
  // Requirement 1: configurable max tokens (output cap).
  MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(1024),
  MAX_INPUT_CHARS: z.coerce.number().int().positive().default(60_000),
  // Most model calls one `ask` run may make. Protects the bill from a loop that never ends.
  MAX_STEPS: z.coerce.number().int().positive().default(5),
});

export type Config = {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  maxInputChars: number;
  maxSteps: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${issues.join("\n")}`);
  }
  const e = parsed.data;
  return {
    apiKey: e.OPENROUTER_API_KEY,
    model: e.OPENROUTER_MODEL,
    maxOutputTokens: e.MAX_OUTPUT_TOKENS,
    maxInputChars: e.MAX_INPUT_CHARS,
    maxSteps: e.MAX_STEPS,
  };
}

// Separate from loadConfig: calling SEC needs no OpenRouter key.
export function loadSecUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.SEC_USER_AGENT?.trim();
  if (!value) throw new Error("SEC_USER_AGENT is required to call SEC EDGAR (see .env.example)");
  return value;
}
