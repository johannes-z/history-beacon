import * as client from "openid-client";
import type { OidcConfig } from "../config.ts";
import { decrypt, encrypt } from "../crypto.ts";

const TX_PURPOSE = "oidc-tx";
export const TX_MAX_AGE_S = 600;

type Transaction = {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  exp: number;
};

type OidcIdentity = {
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
  authTime: number;
  isAdmin: boolean;
};

export class OidcDeniedError extends Error {}

function stringClaim(claims: Record<string, unknown>, name: string): string | null {
  const v = claims[name];
  return typeof v === "string" ? v : null;
}

function groupsOf(claims: Record<string, unknown>, claim: string): string[] {
  const v = claims[claim];
  if (Array.isArray(v)) return v.filter((g): g is string => typeof g === "string");
  return typeof v === "string" ? v.split(/[,\s]+/).filter(Boolean) : [];
}

export function createOidc(cfg: OidcConfig, secret: string, allowInsecure: boolean) {
  let discovered: Promise<client.Configuration> | null = null;
  const configuration = () => {
    discovered ??= client
      .discovery(
        new URL(cfg.issuer),
        cfg.clientId,
        cfg.clientSecret ?? undefined,
        cfg.clientSecret ? undefined : client.None(),
        allowInsecure ? { execute: [client.allowInsecureRequests] } : undefined,
      )
      .catch((err: unknown) => {
        discovered = null; // retry discovery on the next login instead of caching the failure
        throw err;
      });
    return discovered;
  };

  return {
    async start(returnTo: string, maxAgeSeconds: number | null, now: number) {
      const config = await configuration();
      const tx: Transaction = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
        returnTo,
        exp: now + TX_MAX_AGE_S * 1000,
      };
      const params: Record<string, string> = {
        redirect_uri: cfg.redirectUri,
        scope: cfg.scopes,
        state: tx.state,
        nonce: tx.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(tx.verifier),
        code_challenge_method: "S256",
      };
      if (maxAgeSeconds !== null) params.max_age = String(maxAgeSeconds);
      return {
        url: client.buildAuthorizationUrl(config, params).toString(),
        cookie: encrypt(secret, TX_PURPOSE, JSON.stringify(tx)),
      };
    },

    /** Validates state, nonce, PKCE, issuer, audience and signature (openid-client), then the allow lists. */
    async finish(callbackSearch: string, txCookie: string | undefined, now: number) {
      const raw = txCookie ? decrypt(secret, TX_PURPOSE, txCookie) : null;
      if (!raw) throw new OidcDeniedError("missing_transaction");
      const tx: Transaction = JSON.parse(raw);
      if (tx.exp < now) throw new OidcDeniedError("transaction_expired");
      const config = await configuration();
      const currentUrl = new URL(cfg.redirectUri);
      currentUrl.search = callbackSearch;
      const tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: tx.verifier,
        expectedState: tx.state,
        expectedNonce: tx.nonce,
        idTokenExpected: true,
      });
      const idClaims = tokens.claims();
      if (!idClaims) throw new OidcDeniedError("missing_id_token");
      let claims: Record<string, unknown> = { ...idClaims };
      if (!(cfg.groupsClaim in claims) && config.serverMetadata().userinfo_endpoint) {
        const info = await client.fetchUserInfo(config, tokens.access_token, idClaims.sub);
        claims = { ...info, ...claims };
      }
      const groups = groupsOf(claims, cfg.groupsClaim);
      const names = [
        idClaims.sub,
        stringClaim(claims, "email"),
        stringClaim(claims, "preferred_username"),
      ];
      const restricted = cfg.allowedUsers.length > 0 || cfg.allowedGroups.length > 0;
      const allowed =
        !restricted ||
        names.some((n) => n !== null && cfg.allowedUsers.includes(n)) ||
        groups.some((g) => cfg.allowedGroups.includes(g));
      if (!allowed) throw new OidcDeniedError("not_allowed");
      const identity: OidcIdentity = {
        issuer: idClaims.iss,
        subject: idClaims.sub,
        email: stringClaim(claims, "email"),
        name: stringClaim(claims, "name") ?? stringClaim(claims, "preferred_username"),
        authTime: typeof idClaims.auth_time === "number" ? idClaims.auth_time * 1000 : now,
        isAdmin: groups.some((g) => cfg.adminGroups.includes(g)),
      };
      return { identity, returnTo: tx.returnTo };
    },

    async logoutUrl(postLogoutRedirect: string): Promise<string | null> {
      const config = await configuration();
      if (!config.serverMetadata().end_session_endpoint) return null;
      return client
        .buildEndSessionUrl(config, {
          post_logout_redirect_uri: postLogoutRedirect,
          client_id: cfg.clientId,
        })
        .toString();
    },
  };
}

export type Oidc = ReturnType<typeof createOidc>;
