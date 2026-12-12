# TODO

## MCP server

- [x] **Phase A:** Streamable HTTP MCP server on `127.0.0.1`, no auth, exposing `get_xbrl_fact`.
  Done when the MCP Inspector returns Apple FY2024 revenue = 391,035,000,000 USD (period ended 2024-09-28).
  See [docs/decisions/0001-mcp-server.md](docs/decisions/0001-mcp-server.md).
  - [x] Server, tests (`npm test`), live SEC check through the MCP client: 391,035,000,000 USD. (2026-12-12)
  - [x] Owner checked it in the MCP Inspector (`npm run mcp`, then `npx @modelcontextprotocol/inspector`).
- [ ] **Phase B: OAuth 2.1.** Start only after Phase A is confirmed to work well.
  Protect the HTTP server the way the MCP spec defines: protected-resource metadata
  (`/.well-known/oauth-protected-resource`), an authorization server or provider, and token validation
  on every request. Write a new decision record (0002) before coding.
