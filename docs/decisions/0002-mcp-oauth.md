# 0002: OAuth 2.1 for the MCP server (Phase B)

- **Status:** Accepted. Server side implemented and tested; real login blocked (see Open risks). [TODO.md](../../TODO.md).
- **Date:** 2026-12-12
- **Builds on:** [0001](0001-mcp-server.md), decision 6 (OAuth 2.1 as the target, built after Phase A).
- **Note on the reasons:** the "Why" lines were drafted from each option's upsides and accepted by the owner.

## Context

Phase A is done: `src/mcp/server.ts` serves `get_xbrl_fact` over Streamable HTTP on `127.0.0.1` with no auth.
Phase B adds the protection the MCP spec defines for HTTP servers: OAuth 2.1.

OAuth has two roles, and the MCP spec keeps them apart:

- **Authorization Server (AS):** logs the user in and issues access tokens.
- **Resource Server (RS):** receives requests carrying a token and decides whether to accept them.
  Our MCP server is the RS.

SDK v2 (`@modelcontextprotocol/server` 2.5.0) implements the RS side only: `requireBearerAuth`,
`requireScopes`, `oauthMetadataResponse` (protected-resource metadata). It ships no AS. So the main question
is where tokens come from, and the rest follows from that.

### The flow we are building

1. A client (the MCP Inspector) calls `/mcp` with no token and gets `401` with
   `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource"`.
2. The client reads that metadata and finds our AS (WorkOS AuthKit).
3. The user logs in at AuthKit, and the client gets an access token (a JWT) for our server.
4. The client calls `/mcp` again with `Authorization: Bearer <token>`. Our server verifies the signature,
   issuer, audience, expiry and scope, then runs the tool.

## Decisions

### 1. Authorization Server

| Option | Upsides | Downsides |
|---|---|---|
| **Hosted IdP (Auth0, WorkOS...)** | The real-world setup; free tier; login, consent and token signing done for you | Needs an account and internet; setup is dashboard clicks, not code |
| Keycloak in Docker | Real, standards-complete, local, offline, no vendor | Heavy (Java, ~500 MB image); its admin console is a topic of its own |
| Write a minimal AS ourselves | Deepest understanding of every OAuth step | Biggest scope; security-sensitive code that's easy to get subtly wrong; never shippable |
| Mock AS for dev/tests | Tiny, fast, works in offline tests | No real login; proves token checking, not a real flow |

**Choice:** Hosted IdP.
**Why:** It is how production MCP servers are actually protected. The provider handles the
security-critical parts (login, consent, signing keys), so I can focus on what my server must do as a
Resource Server: verify tokens correctly. The free tier costs nothing while learning.

### 2. Provider

| Option | Upsides | Downsides |
|---|---|---|
| Auth0 | Most widely used; huge docs and community; standard JWTs | Big dashboard with many concepts; DCR off by default |
| **WorkOS (AuthKit)** | Documents MCP servers directly; free tier; simpler model | Smaller community; knowledge less transferable |
| Other (Clerk, Stytch, Descope...) | Some market MCP support | Spec support (DCR, resource indicators) would need checking first |

**Choice:** WorkOS AuthKit.
**Why:** WorkOS documents the MCP setup directly (protected-resource metadata, resource indicators,
token verification), so the guide matches what I am building instead of me translating a generic OAuth
guide. Its model is simpler, which keeps attention on MCP auth, not on the vendor.

### 3. Client registration

| Option | Upsides | Downsides |
|---|---|---|
| **Pre-registered client** | One dashboard app, paste its client ID into the Inspector; predictable; nobody else can register clients; easiest to debug | Each new client (Claude Code, claude.ai) needs a manual setup step |
| Dynamic Client Registration (DCR) | Clients register themselves; plug-and-play for any client | Open endpoint anyone can use to create clients; another moving part |

**Choice:** Pre-registered client.
**Why:** One known client is predictable and easy to debug while I learn the flow, and it keeps the
tenant closed: nobody can register clients I didn't create. Self-registration (DCR, or WorkOS's CIMD)
can come later, once the basic flow is proven.

### 4. Token validation

| Option | Upsides | Downsides |
|---|---|---|
| **JWT verified locally (JWKS)** | No network call per request (keys cached); keeps working if the AS is briefly down; teaches how JWTs work | Revoked tokens stay valid until they expire; `iss`, `aud`, `exp` must be checked correctly |
| Introspection (RFC 7662) | Instant revocation; token can be opaque | One extra network call per request; breaks when the AS is down; server needs its own credentials |

**Choice:** JWT verified locally against the AuthKit JWKS.
**Why:** Local verification is fast and doesn't make my server depend on the AS being up for every
request, and it teaches what a JWT actually contains. The revocation gap is small here because AuthKit
access tokens expire after 5 minutes by default.

### 5. Scopes

| Option | Upsides | Downsides |
|---|---|---|
| **One scope, `xbrl:read`** | Least privilege; teaches `requireScopes` and the `403 insufficient_scope` challenge; easy to extend | Must also be configured in the AS |
| No scope (any valid token) | Simplest | Any token for this audience works; adding scopes later changes the contract |

**Choice:** One scope, `xbrl:read`.
**Why:** Least privilege: a token must be granted permission for this tool, not just be valid. Starting
with a scope now means adding more tools later is just adding more scopes, without changing the contract
for existing clients.

### 6. Where it runs

| Option | Upsides | Downsides |
|---|---|---|
| **Still localhost** | One new thing at a time; the Inspector supports OAuth against localhost; deployment gets its own phase | claude.ai connectors can't reach it yet |
| Deploy remotely now | The full real thing: public HTTPS, usable from claude.ai | Two big topics at once; failures are hard to attribute |

**Choice:** Still localhost.
**Why:** Changing one thing at a time means that when something breaks, I know it's OAuth and not
hosting, HTTPS or secrets. Deployment becomes its own phase with its own decision record.

## What WorkOS's docs say (checked 2026-12-12)

Sources: workos.com/docs/authkit/mcp, /authkit/connect/token-claims, /authkit/connect/oauth.

- JWKS: `https://<authkit-domain>/oauth2/jwks`. Issuer: the AuthKit domain URL.
- Audience: register the MCP endpoint URL as a **Resource Indicator** in the dashboard; tokens are issued
  with `aud` equal to the requested `resource` (RFC 8707).
- Our server must serve `/.well-known/oauth-protected-resource` with `authorization_servers` set to the
  AuthKit domain. AuthKit serves its own `/.well-known/oauth-authorization-server`.
- Dashboard OAuth applications get a `client_id`; their assigned permissions become scopes, carried in the
  `scope` claim (space-separated). There is no `permissions` claim.
- CIMD is off by default; DCR must be enabled explicitly.
- Access tokens last 5 minutes by default.
- Free: first 1M monthly active users; staging environments are free.

## Open risks (test these first, before code depends on them)

1. **localhost is not documented.** It's unclear whether a Resource Indicator or redirect URI can be
   `http://localhost`. If not, the fallback is an HTTPS tunnel. That is a scope change, so ask before doing it.
2. **PKCE on dashboard apps is contradictory in the docs.** One page says PKCE is only for DCR-created apps;
   another says dashboard "Public" apps must use it. The Inspector uses PKCE, so if login fails, check this first.

### What happened in the first real login attempt (2026-12-12)

- Server side works against the real AuthKit: metadata fetched at startup, protected-resource metadata
  served, first request answered `401` with the right `WWW-Authenticate` challenge.
- Inspector without a client ID tried DCR and failed ("does not support dynamic client registration"):
  expected, DCR is off (decision 3). Fix: set the Client ID in the server's OAuth Settings in the Inspector.
- First client ID was not an OAuth application (`application_not_found`; AuthKit answered the same for a
  made-up ID). Likely the environment Client ID from the API Keys page. Fix: create a Connect OAuth application.
- With the Connect application: "The redirect URI provided for the application was invalid". **Blocked here.**
  Next: compare the Inspector's redirect URI with the one registered in WorkOS, and probe AuthKit with
  variants to see if `http://localhost` redirect URIs are accepted at all (risk 1). A tunnel for the MCP
  server would NOT fix this: the redirect URI belongs to the Inspector, not to our server.

## Consequences

- New config: `WORKOS_AUTHKIT_DOMAIN` (issuer) and `MCP_RESOURCE_URL` (expected `aud`).
- Auth switch `MCP_AUTH=oauth|none` (added by the owner's request, 2026-12-12), so the server stays usable
  locally while the real login is blocked. Default is `oauth`: a missing or misspelled value fails closed.
  `none` logs a warning at startup and is still bound to `127.0.0.1`. In code it must be written out
  (`createHttpServer({ auth: null })`); it is never a default.
- A new route: `/.well-known/oauth-protected-resource`.
- Every `/mcp` request needs a valid bearer token: `401` without one, `403` without `xbrl:read`.
- Probably a new dependency (e.g. `jose`) for JWKS fetching and JWT verification, to be confirmed against
  what SDK v2 offers.
- Offline tests sign their own JWTs with a local test key, so `npm test` stays offline.
- Phase A's Host/Origin guard and `127.0.0.1` binding stay.
