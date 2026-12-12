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
  on every request. Decisions: [docs/decisions/0002-mcp-oauth.md](docs/decisions/0002-mcp-oauth.md).
  - [ ] Owner: WorkOS account, staging environment, AuthKit domain, Resource Indicator for the MCP URL,
    `xbrl:read` permission, one OAuth application (client ID) with that permission.
  - [ ] Check the open risks first: localhost Resource Indicator/redirect URI, PKCE on a dashboard app.
  - [x] Implement: metadata route, bearer check (JWKS, iss, aud, exp, scope), offline tests with test-signed JWTs.
    Startup against the real AuthKit domain checked: metadata served, 401 challenge correct. (2026-12-12)
  - [x] `MCP_AUTH=oauth|none` switch (default oauth) so the server is usable locally meanwhile.
  - [ ] **Blocked:** Inspector login fails with "redirect URI invalid". Compare Inspector redirect URI vs WorkOS
    app; probe AuthKit for localhost support. Details in 0002, "What happened in the first real login attempt".
  - [ ] Inspector login flow end to end, then tool call returns Apple FY2024 revenue.
