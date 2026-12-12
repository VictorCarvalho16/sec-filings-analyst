# 0001: MCP server exposing `get_xbrl_fact`

- **Status:** Accepted (Phase A). Phase B (OAuth 2.1) is planned, see [TODO.md](../../TODO.md).
- **Date:** 2026-12-12

## Context

`get_xbrl_fact` (`src/tools/getXbrlFact.ts`) looks up a company's annual revenue from SEC Company Facts
(XBRL). Today only our own `ask` agent loop can use it, because the tool is a hardcoded array in our code.

MCP (Model Context Protocol) is a standard way to expose tools to any AI client (Claude Code, Claude
Desktop, claude.ai, other agents). An MCP server publishes its tools (`tools/list`), and clients call them
(`tools/call`). Building one turns our tool into something any MCP client can use, and teaches the protocol.

## Decisions

Each decision lists the options considered, their upsides and downsides, the choice, and why.

### 1. SDK version

| Option | Upsides | Downsides |
|---|---|---|
| **v2, `@modelcontextprotocol/server` (2.5.0)** | Current major line; split into small packages; new spec features land here first; future docs target it | Fewer tutorials and answers online; older examples show v1 code that won't match |
| v1, `@modelcontextprotocol/sdk` (1.32.2) | Still maintained; many tutorials and reference servers; one package for client and server | The old line; APIs I would migrate away from later; new spec features may arrive late or never |

**Choice:** v2.
**Why:** v2 is the current major version, so new spec features and future docs target it first. Learning
it now avoids learning v1 APIs I would later have to migrate away from.

### 2. Transport

| Option | Upsides | Downsides |
|---|---|---|
| stdio | Simplest; client starts the server as a child process; no port, no auth | Local only; one client per process; any `console.log` to stdout breaks the protocol |
| **Streamable HTTP** | A real network service: can run remotely, serve many clients, be deployed | More to build and get wrong: port, sessions, CORS, auth |
| Both | Shows the tool code doesn't change, only the transport | Twice the setup and testing |

**Choice:** Streamable HTTP.
**Why:** Streamable HTTP is how real remote MCP servers are deployed (hosted servers, claude.ai
connectors). stdio only works for local child processes. I want to learn the transport used in production.

### 3. Where the code lives

| Option | Upsides | Downsides |
|---|---|---|
| **Same repo, `src/mcp/server.ts`** | Reuses `getXbrlFact()` and its tests; one `package.json`; MCP layer is a thin adapter | CLI and server share dependencies; hard to publish the server on its own |
| Separate package/repo | Clean boundary; publishable; own versioning | Must copy or extract `getXbrlFact` into a shared library first; a big scope jump |

**Choice:** Same repo, `src/mcp/server.ts`.
**Why:** Keeping the server in this repo lets it reuse `getXbrlFact()` and its tests directly. The MCP layer
stays a thin adapter, with one setup and one place to change the tool logic. Good enough while everything
is tested locally.

### 4. Manual testing client

| Option | Upsides | Downsides |
|---|---|---|
| **MCP Inspector** (`npx @modelcontextprotocol/inspector`) | Shows raw JSON-RPC (`initialize`, `tools/list`, `tools/call`); no LLM cost; repeatable | No model involved, so no lesson on how an LLM chooses the tool |
| Claude Code (`claude mcp add`) | A real agent uses the tool; shows why the tool description matters | Hides the protocol; costs tokens |
| Our own agent loop as MCP client | `ask` discovers tools via `tools/list` instead of a hardcoded array | Biggest change; touches `loop.ts`; needs the client SDK |

**Choice:** MCP Inspector.
**Why:** The Inspector shows the raw protocol messages (`initialize`, `tools/list`, `tools/call`) with no
LLM in between. It costs no tokens, gives repeatable results, and lets me see exactly what my server sends.

### 5. HTTP session mode

| Option | Upsides | Downsides |
|---|---|---|
| **Stateless** | Each POST stands alone; no session IDs or cleanup; scales easily | No server-initiated messages (notifications, sampling, progress streams) |
| Stateful (`Mcp-Session-Id`) | Teaches sessions: header, session map, cleanup on DELETE | More code; memory leaks if cleanup is forgotten; feature unused here |

**Choice:** Stateless.
**Why:** My tool is a pure lookup: same input, same output, nothing to remember between calls. Stateless
means no session IDs to track and nothing to clean up. It is also the direction the MCP spec and SDKs are
moving.

### 6. Access and authentication

| Option | Upsides | Downsides |
|---|---|---|
| Localhost only (`127.0.0.1`), no auth | Only this machine can reach it; zero auth code; SDK DNS-rebinding protection | Not usable remotely; binding `0.0.0.0` would expose the server (and our SEC rate limit) to the network |
| Static bearer token | Easy; a real lesson in protecting an endpoint | Shared secret, no users or expiry; not what the MCP spec defines |
| **OAuth 2.1** | The auth the MCP spec defines for remote servers; what claude.ai connectors expect | Large topic: authorization server, metadata discovery, token validation; more code than the tool itself |

**Choice:** OAuth 2.1 as the target, built in two phases:

- **Phase A (now):** bind to `127.0.0.1`, no auth. Done when the Inspector returns Apple FY2024 revenue =
  391,035,000,000 USD (period ended 2024-09-28) through MCP.
- **Phase B (later):** add OAuth 2.1, only after Phase A is confirmed to work well. Tracked in
  [TODO.md](../../TODO.md).

**Why:** OAuth 2.1 is what the MCP spec defines for protecting remote servers, so it is the realistic choice
for an HTTP server. Any other scheme would be a shortcut I'd have to replace later. Phasing keeps each step
small: first prove the server and tool work, then add auth on top of a known-good base.

### 7. Tool output format

| Option | Upsides | Downsides |
|---|---|---|
| **`structuredContent` + `outputSchema`** | Typed object validated against a declared schema; text copy kept for older clients | A second schema to keep in sync; some clients only show the text |
| Text only (JSON string) | Simplest; what `ask` does today; every client supports it | Client must parse a string; no contract |

**Choice:** `structuredContent` + `outputSchema`.
**Why:** The client gets a typed object (value, unit, period, source filing) checked against a declared
schema, so results always have the same shape and programs can use them without parsing text. A text copy
is still included for clients and people that only read text.

Note: the schema guarantees the *shape*, not the *truth* (AGENTS.md, business rule 9).

### 8. Error handling

| Option | Upsides | Downsides |
|---|---|---|
| **Tool result with `isError: true`** | The model sees the error and can recover; same pattern as our loop's `is_error`; what the spec recommends for tool failures | Must not leak internals (stack traces, the SEC User-Agent) in messages |
| Throw a JSON-RPC protocol error | Clear failure signal for the client program | The model usually never sees it and can't self-correct; meant for bad requests, not business failures |

**Choice:** Tool result with `isError: true`.
**Why:** This keeps the pattern the `ask` loop already uses. The model reads the error message ("unknown
ticker", "no data for FY2019") and can fix its call on the next step, instead of the run crashing. It also
makes failures easy to read while debugging.

## Consequences

- New dependency: `@modelcontextprotocol/server` (v2) plus its HTTP transport.
- New entry point `src/mcp/server.ts` and an `npm run mcp` script; `getXbrlFact()` is reused unchanged.
- The tool needs an output schema next to its existing input schema.
- Phase A is local only and must not be bound to a public interface.
- `SEC_USER_AGENT` is still required, since the server calls the SEC on every tool call.
