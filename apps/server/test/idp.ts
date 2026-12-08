/** Minimal OpenID Provider for tests, built with Web Crypto: discovery, JWKS, token, userinfo. */

type Claims = Record<string, unknown> & { sub: string };
/** Deliberate faults injected into the ID token. */
export type Tamper = { iss?: string; aud?: string; nonce?: string; authAgeSeconds?: number };

type Grant = {
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce: string;
  claims: Claims;
  userinfo: Record<string, unknown> | null;
  tamper: Tamper;
};

const b64url = (data: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(
    typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data),
  ).toString("base64url");

export async function startIdp(opts: { endSession?: boolean; userinfo?: boolean } = {}) {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1", use: "sig" };
  const grants = new Map<string, Grant>();
  const accessTokens = new Map<string, Grant>();
  const tokenRequests: URLSearchParams[] = [];

  const sign = async (payload: Record<string, unknown>) => {
    const input = `${b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }))}.${b64url(JSON.stringify(payload))}`;
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${b64url(sig)}`;
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname === "/idp/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          ...(opts.userinfo ? { userinfo_endpoint: `${issuer}/userinfo` } : {}),
          ...(opts.endSession ? { end_session_endpoint: `${issuer}/logout` } : {}),
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (url.pathname === "/idp/jwks") return Response.json({ keys: [jwk] });
      if (url.pathname === "/idp/token" && req.method === "POST") {
        const form = new URLSearchParams(await req.text());
        tokenRequests.push(form);
        const code = form.get("code") ?? "";
        const grant = grants.get(code);
        grants.delete(code);
        const verifier = form.get("code_verifier") ?? "";
        const challenge = b64url(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
        );
        if (
          !grant ||
          form.get("grant_type") !== "authorization_code" ||
          form.get("redirect_uri") !== grant.redirectUri ||
          challenge !== grant.challenge
        ) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const now = Math.floor(Date.now() / 1000);
        const idToken = await sign({
          iss: grant.tamper.iss ?? issuer,
          aud: grant.tamper.aud ?? grant.clientId,
          iat: now,
          exp: now + 300,
          nonce: grant.tamper.nonce ?? grant.nonce,
          auth_time: now - (grant.tamper.authAgeSeconds ?? 0),
          ...grant.claims,
        });
        const accessToken = `at-${crypto.randomUUID()}`;
        accessTokens.set(accessToken, grant);
        return Response.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken,
        });
      }
      if (url.pathname === "/idp/userinfo") {
        const grant = accessTokens.get(
          req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "",
        );
        if (!grant) return new Response(null, { status: 401 });
        return Response.json({ sub: grant.claims.sub, ...grant.userinfo });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const issuer: string = `http://127.0.0.1:${server.port}/idp`;

  return {
    issuer,
    tokenRequests,
    /**
     * Plays the user logging in at the authorization endpoint the app redirected to;
     * returns the callback path the browser would be sent back to.
     */
    authorize(
      authorizationUrl: string,
      claims: Claims,
      o: { tamper?: Tamper; userinfo?: Record<string, unknown>; state?: string } = {},
    ) {
      const u = new URL(authorizationUrl);
      const p = (name: string) => u.searchParams.get(name) ?? "";
      if (u.origin + u.pathname !== `${issuer}/authorize`) throw new Error("wrong endpoint");
      if (p("code_challenge_method") !== "S256") throw new Error("PKCE S256 expected");
      const code = crypto.randomUUID();
      grants.set(code, {
        clientId: p("client_id"),
        redirectUri: p("redirect_uri"),
        challenge: p("code_challenge"),
        nonce: p("nonce"),
        claims,
        userinfo: o.userinfo ?? null,
        tamper: o.tamper ?? {},
      });
      const callback = new URL(p("redirect_uri"));
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", o.state ?? p("state"));
      return callback.pathname + callback.search;
    },
    stop: () => server.stop(true),
  };
}

export type TestIdp = Awaited<ReturnType<typeof startIdp>>;
