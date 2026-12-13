import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { authenticateCrmMcpToken, createCrmMcpToken, requireCrmMcpWorkspacePermission, revokeCrmMcpToken } from "../lib/server/crm-mcp-auth.mjs";

function createDb() {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE crm_users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL,
      issuer TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active'
    );
    INSERT INTO crm_users(id,email,name,issuer,subject) VALUES
      ('user-1','owner@example.com','Owner','https://auth.example','owner'),
      ('user-2','member@example.com','Member','https://auth.example','member');
    CREATE TABLE crm_mcp_tokens (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES crm_users(id),
      token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, expires_at TEXT NOT NULL,
      last_used_at TEXT, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE crm_tenants(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE crm_memberships(tenant_id TEXT NOT NULL,user_id TEXT NOT NULL,role TEXT NOT NULL);
    CREATE TABLE crm_units(tenant_id TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,slug TEXT NOT NULL,category TEXT,website TEXT,accent TEXT,active INTEGER DEFAULT 1);
    CREATE TABLE crm_unit_access(tenant_id TEXT NOT NULL,unit_id TEXT NOT NULL,user_id TEXT NOT NULL,can_view_financials INTEGER DEFAULT 0);
  `);
  const db = {
    prepare(sql) {
      let bindings = [];
      return {
        bind(...values) {
          bindings = values;
          return this;
        },
        async first() {
          return database.prepare(sql).get(...bindings) || null;
        },
        async all() {
          return { results: database.prepare(sql).all(...bindings) };
        },
        async run() {
          const result = database.prepare(sql).run(...bindings);
          return { meta: { changes: Number(result.changes) } };
        },
      };
    },
    close() {
      database.close();
    },
  };
  return { db, database };
}

function base64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  return Buffer.from(bytes).toString("base64url");
}

async function createSignedToken(privateKey, claims, kid = "crm-auth-test") {
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = base64url(JSON.stringify(claims));
  const input = `${head}.${body}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input));
  return `${input}.${base64url(signature)}`;
}

test("Panigale Auth access tokens validate signature, issuer, audience and lifetime, then use CRM-local permissions", async () => {
  const { db, database } = createDb();
  const issuer = "https://auth.example";
  const audience = "crm-public-client";
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const publicJwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "crm-auth-test", alg: "RS256", use: "sig", key_ops: ["verify"] };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => String(input) === `${issuer}/api/oidc/jwks`
    ? Response.json({ keys: [publicJwk] })
    : new Response("unexpected URL", { status: 404 });
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, sub: "owner", aud: audience, azp: audience, iat: now, exp: now + 300, jti: "auth-mcp-test-token-0001", token_use: "access", email: "owner@example.com", email_verified: true, scope: "openid profile email" };
  const env = { AUTH_ISSUER: issuer, PANIGALE_AUTH_CLIENT_ID: audience };
  try {
    await assert.rejects(authenticateCrmMcpToken(db, request(), env), error => error instanceof Response && error.status === 401);
    await assert.rejects(authenticateCrmMcpToken(db, request("not-a-jwt"), env), error => error instanceof Response && error.status === 401);

    const valid = await createSignedToken(pair.privateKey, claims);
    const user = await authenticateCrmMcpToken(db, request(valid), env);
    assert.equal(user.id, "user-1");
    database.exec("INSERT INTO crm_tenants(id,name,slug) VALUES('tenant-1','CRM workspace','crm-workspace'); INSERT INTO crm_memberships(tenant_id,user_id,role) VALUES('tenant-1','user-1','superadmin');");
    const gatewayToken = await createSignedToken(pair.privateKey, {
      ...claims, jti: "auth-mcp-test-gateway-0001", mcp_agent_id: "12345678-1234-4234-8234-123456789abc",
      mcp_organization_id: "tenant-1", mcp_tool_names: ["crm_get_context"],
    });
    const gatewayUser = await authenticateCrmMcpToken(db, request(gatewayToken), env);
    const allowedGatewayRequest = await requireCrmMcpWorkspacePermission(db, gatewayUser, new Request("https://crm.example/api/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "crm_get_context", arguments: {} } }),
    }));
    assert.equal((await allowedGatewayRequest.json()).params.arguments.tenantId, "tenant-1");
    await assert.rejects(requireCrmMcpWorkspacePermission(db, gatewayUser, new Request("https://crm.example/api/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "crm_list_records", arguments: { tenantId: "tenant-1" } } }),
    })), error => error instanceof Response && error.status === 403);
    await assert.rejects(requireCrmMcpWorkspacePermission(db, gatewayUser, new Request("https://crm.example/api/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "crm_get_context", arguments: { tenantId: "tenant-2" } } }),
    })), error => error instanceof Response && error.status === 403);
    await assert.rejects(requireCrmMcpWorkspacePermission(db, user, new Request("https://crm.example/api/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "crm_list_records", arguments: { tenantId: "tenant-not-granted", resource: "contacts" } } }),
    })), error => error instanceof Response && error.status === 403);

    const invalidSignaturePair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    await assert.rejects(authenticateCrmMcpToken(db, request(await createSignedToken(invalidSignaturePair.privateKey, claims)), env), error => error instanceof Response && error.status === 401);
    for (const altered of [
      { aud: "another-client" },
      { iss: "https://wrong-issuer.example" },
      { exp: now - 1 },
    ]) {
      await assert.rejects(authenticateCrmMcpToken(db, request(await createSignedToken(pair.privateKey, { ...claims, ...altered })), env), error => error instanceof Response && error.status === 401);
    }
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
  }
});

function request(token) {
  return new Request("https://crm.example/api/mcp", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("MCP keys are one-time secrets, hashed at rest, user-bound, and revocable", async () => {
  const { db, database } = createDb();
  try {
    const issued = await createCrmMcpToken(db, "user-1", "Codex laptop");
    assert.match(issued.token, /^pg_crm_mcp_[A-Za-z0-9_-]{43}$/);
    const stored = database.prepare("SELECT token_hash FROM crm_mcp_tokens WHERE id=?").get(issued.id);
    assert.notEqual(stored.token_hash, issued.token);

    const user = await authenticateCrmMcpToken(db, request(issued.token));
    assert.equal(user.id, "user-1");
    assert.ok(database.prepare("SELECT last_used_at FROM crm_mcp_tokens WHERE id=?").get(issued.id).last_used_at);

    assert.equal(await revokeCrmMcpToken(db, "user-2", issued.id), false);
    assert.equal(await revokeCrmMcpToken(db, "user-1", issued.id), true);
    await assert.rejects(authenticateCrmMcpToken(db, request(issued.token)), error => error instanceof Response && error.status === 401);
  } finally {
    db.close();
  }
});

test("MCP keys reject missing, expired, and suspended-user credentials and cap active keys", async () => {
  const { db, database } = createDb();
  try {
    await assert.rejects(authenticateCrmMcpToken(db, request()), error => error instanceof Response && error.status === 401);
    const issued = await createCrmMcpToken(db, "user-1", "Expiring key");
    database.prepare("UPDATE crm_mcp_tokens SET expires_at=datetime('now','-1 minute') WHERE id=?").run(issued.id);
    await assert.rejects(authenticateCrmMcpToken(db, request(issued.token)), error => error instanceof Response && error.status === 401);

    for (let index = 0; index < 10; index++) await createCrmMcpToken(db, "user-2", `Key ${index}`);
    await assert.rejects(createCrmMcpToken(db, "user-2", "Overflow"), error => error instanceof Response && error.status === 409);

    const suspended = await createCrmMcpToken(db, "user-1", "Suspended key");
    database.prepare("UPDATE crm_users SET status='suspended' WHERE id='user-1'").run();
    await assert.rejects(authenticateCrmMcpToken(db, request(suspended.token)), error => error instanceof Response && error.status === 401);
  } finally {
    db.close();
  }
});
