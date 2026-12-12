// Phase B: our MCP server as an OAuth 2.1 Resource Server. Decisions: docs/decisions/0002-mcp-oauth.md
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthMetadata, type OAuthTokenVerifier } from "@modelcontextprotocol/server";

// Decision 5: the one permission a token needs to call get_xbrl_fact.
export const REQUIRED_SCOPE = "xbrl:read";

export type JwtVerifierOptions = {
  issuer: string; // who must have signed the token: the AuthKit domain
  audience: string; // who the token must be FOR: this server's URL (RFC 8707 resource indicator)
  keys: JWTVerifyGetKey; // where the public keys come from: AuthKit's JWKS, or a local test key set
};

// Decision 4: verify the JWT locally. No call to AuthKit per request, only a cached key download.
export function createJwtVerifier({ issuer, audience, keys }: JwtVerifierOptions): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      let payload;
      try {
        // jose checks: the signature (with AuthKit's public key), `iss`, `aud`, and `exp`/`nbf`.
        // `aud` is the important one: a valid token issued for ANOTHER app must not work here.
        ({ payload } = await jwtVerify(token, keys, { issuer, audience }));
      } catch (err) {
        // Say WHY to the client (expired, wrong audience...) but never echo the token itself.
        throw new OAuthError(OAuthErrorCode.InvalidToken, describeJwtError(err));
      }

      if (typeof payload.client_id !== "string") {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Token has no client_id claim.");
      }
      // WorkOS puts granted permissions in `scope`, a space-separated string (no `permissions` claim).
      const scopes = typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [];

      return {
        token,
        clientId: payload.client_id,
        scopes, // the SDK compares these with requiredScopes and answers 403 when one is missing
        expiresAt: payload.exp, // the SDK refuses tokens without an expiry
        resource: new URL(audience), // already checked by jose; the SDK compares it with expectedResource
        extra: { sub: payload.sub },
      };
    },
  };
}

function describeJwtError(err: unknown): string {
  if (err instanceof joseErrors.JWTExpired) return "Token expired.";
  if (err instanceof joseErrors.JWTClaimValidationFailed) return `Token claim "${err.claim}" is not valid for this server.`;
  if (err instanceof joseErrors.JWSSignatureVerificationFailed) return "Token signature is not valid.";
  if (err instanceof joseErrors.JWKSNoMatchingKey) return "Token was not signed by a known key.";
  if (err instanceof joseErrors.JOSEError) return `Token rejected (${err.code}).`;
  return "Token could not be verified.";
}

// Production key source: AuthKit's public keys. jose caches them and refetches when a new key id appears.
export function authkitKeys(issuer: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${issuer}/oauth2/jwks`));
}

// Discovery: read AuthKit's own metadata once at startup, so we never hand-copy endpoint URLs.
// We re-publish it, and clients use it to find the login and token endpoints.
export async function fetchAuthServerMetadata(issuer: string): Promise<OAuthMetadata> {
  const url = `${issuer}/.well-known/oauth-authorization-server`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Could not read AuthKit metadata: HTTP ${res.status} for ${url}`);
  const metadata = (await res.json()) as OAuthMetadata;
  // The issuer inside the document must be the one we configured; otherwise tokens would never match.
  if (metadata.issuer !== issuer) {
    throw new Error(`AuthKit metadata issuer is "${metadata.issuer}", expected "${issuer}". Check WORKOS_AUTHKIT_DOMAIN.`);
  }
  return metadata;
}
