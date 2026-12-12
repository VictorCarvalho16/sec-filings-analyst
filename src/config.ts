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

// MCP server settings. Separate from loadConfig: the server needs no OpenRouter key.
const mcpSchema = z
  .object({
    MCP_PORT: z.coerce.number().int().min(1).max(65535).default(3333),
    // Auth switch. Default is "oauth": a missing or misspelled value leaves the server PROTECTED, not open.
    // "none" is for local testing only (the server always binds to 127.0.0.1).
    MCP_AUTH: z.enum(["oauth", "none"]).default("oauth"),
    // The OAuth issuer (decision 0002): https, no trailing slash, exactly as AuthKit reports it.
    WORKOS_AUTHKIT_DOMAIN: z
      .url({ protocol: /^https$/, error: "WORKOS_AUTHKIT_DOMAIN must be https://<your-domain>.authkit.app" })
      .transform((s) => s.replace(/\/+$/, ""))
      .optional(),
    // The audience tokens must carry. Must equal the Resource Indicator registered in WorkOS.
    MCP_RESOURCE_URL: z.url().optional(),
  })
  .refine((e) => e.MCP_AUTH === "none" || e.WORKOS_AUTHKIT_DOMAIN, {
    path: ["WORKOS_AUTHKIT_DOMAIN"],
    message: "required when MCP_AUTH=oauth (the default). Set it, or MCP_AUTH=none for local testing without login.",
  });

export type McpConfig = {
  port: number;
  auth: { issuer: string; resourceUrl: URL } | null; // null = MCP_AUTH=none
};

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const parsed = mcpSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid MCP configuration:\n${issues.join("\n")}`);
  }
  const e = parsed.data;
  if (e.MCP_AUTH === "none") return { port: e.MCP_PORT, auth: null };
  // Unreachable thanks to .refine above, but if it ever happens: fail closed (error), never open (no auth).
  if (!e.WORKOS_AUTHKIT_DOMAIN) throw new Error("WORKOS_AUTHKIT_DOMAIN is required when MCP_AUTH=oauth");
  return {
    port: e.MCP_PORT,
    auth: {
      issuer: e.WORKOS_AUTHKIT_DOMAIN,
      resourceUrl: new URL(e.MCP_RESOURCE_URL ?? `http://localhost:${e.MCP_PORT}/mcp`),
    },
  };
}
