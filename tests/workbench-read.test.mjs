import test from "node:test";
import assert from "node:assert/strict";
import { createWorkbenchCrmReadHandler, findWorkbenchCrmUser, readWorkbenchCrmOverview } from "../lib/server/workbench-read.mjs";
import { verifyWorkbenchAccessToken } from "../lib/server/panigale-auth.mjs";

function request({ authorization = "Bearer signed-token", method = "GET", query = "" } = {}) {
  return new Request(`https://crm.example/api/v1/workbench/crm/overview${query}`, { method, headers: { authorization } });
}
function deps(overrides = {}) {
  const events = [];
  return {
    events,
    clientId: "workbench-client",
    issuer: "https://auth.example",
    verifyAccessToken: async (token, expected) => { events.push(["verify", token, expected]); return { issuer: expected.issuer, subject: "auth-user", email: "admin@example.com", scopes: ["openid", "email", "panigale_superadmin"] }; },
    findUser: async principal => { events.push(["user", principal.subject]); return { id: "crm-user", status: "active" }; },
    getContext: async (userId, tenantId) => { events.push(["context", userId, tenantId]); return { tenantId: "tenant-1", tenant: { id: "tenant-1" }, unitIds: ["unit-1"], units: [{ id: "unit-1", name: "PaniPay", slug: "panipay" }] }; },
    readOverview: async (context, unitId) => { events.push(["read", unitId]); return { tenant: context.tenant, units: [{ id: "unit-1", metrics: { contacts: 2 } }] }; },
    audit: async (user, context, unitId) => { events.push(["audit", unitId]); },
    ...overrides,
  };
}

test("Workbench CRM endpoint fails closed before Auth audience is configured", async () => {
  const config = deps({ clientId: "" });
  const response = await createWorkbenchCrmReadHandler(config)(request());
  assert.equal(response.status, 503);
  assert.equal(config.events.length, 0);
});

test("Workbench CRM endpoint requires bearer Auth token, validates tenant membership and audits authorized reads", async () => {
  const config = deps();
  const handler = createWorkbenchCrmReadHandler(config);
  assert.equal((await handler(request({ authorization: "" }))).status, 401);
  const response = await handler(request({ query: "?tenantId=tenant-1&unitId=unit-1" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tenant: { id: "tenant-1" }, units: [{ id: "unit-1", metrics: { contacts: 2 } }] });
  assert.deepEqual(config.events.find(event => event[0] === "verify")[2], { issuer: "https://auth.example", audience: "workbench-client" });
  assert.deepEqual(config.events.slice(-3).map(event => event[0]), ["context", "read", "audit"]);
});

test("identity without active CRM membership or a requested unit grant is denied", async () => {
  const noCrm = createWorkbenchCrmReadHandler(deps({ findUser: async () => null }));
  assert.equal((await noCrm(request())).status, 403);
  const crossTenant = createWorkbenchCrmReadHandler(deps({ getContext: async () => { throw new Response("denied", { status: 403 }); } }));
  assert.equal((await crossTenant(request({ query: "?tenantId=other-tenant" }))).status, 403);
  const badUnit = createWorkbenchCrmReadHandler(deps({ readOverview: async () => { throw new Response("denied", { status: 403 }); } }));
  assert.equal((await badUnit(request({ query: "?unitId=other-unit" }))).status, 403);
});

test("POST is rejected and no CRM mutations are offered", async () => {
  const config = deps();
  const response = await createWorkbenchCrmReadHandler(config)(request({ method: "POST" }));
  assert.equal(response.status, 405);
  assert.equal(config.events.length, 0);
});

test("CRM identity lookup requires exact issuer and subject, active status, and matching verified email", async () => {
  const seen = [];
  const db = { prepare(sql) { seen.push(sql); return { bind(...args) { seen.push(args); return { first: async () => ({ id: "u1", issuer: args[0], subject: args[1], email: "admin@example.com", status: "active" }) }; } }; } };
  assert.equal((await findWorkbenchCrmUser(db, { issuer: "https://auth.example", subject: "sub1", email: "admin@example.com" })).id, "u1");
  assert.match(seen[0], /WHERE issuer=\? AND subject=\?/);
  assert.deepEqual(seen[1], ["https://auth.example", "sub1"]);
});

test("aggregate reader restricts SQL to granted unit IDs and excludes financial/customer fields", async () => {
  const statements = [];
  const db = { prepare(sql) { statements.push(sql); return { bind() { return { all: async () => ({ results: [{ unit_id: "unit-1", count: 3 }] }) }; } }; } };
  const context = { tenantId: "tenant-1", tenant: { id: "tenant-1" }, unitIds: ["unit-1"], units: [{ id: "unit-1", name: "PaniPay", slug: "panipay" }] };
  await assert.rejects(() => readWorkbenchCrmOverview(db, context, "other-unit"), error => error instanceof Response && error.status === 403);
  const result = await readWorkbenchCrmOverview(db, context);
  assert.equal(result.units[0].metrics.contacts, 3);
  assert.deepEqual(Object.keys(result.units[0].metrics), ["companies", "contacts", "openLeads", "activeProjects", "openTasks"]);
  assert.ok(statements.every(sql => sql.includes("tenant_id=? AND unit_id IN (?)")));
});

function base64url(data) { return Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64url"); }
async function signedToken(privateKey, claims) {
  const header = base64url({ alg: "RS256", kid: "workbench-audit-key", typ: "JWT" });
  const payload = base64url(claims);
  const message = `${header}.${payload}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(message));
  return `${message}.${Buffer.from(signature).toString("base64url")}`;
}

test("JWT verifier requires Auth signature, exact audience, access token, MFA superadmin and email scope", async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  publicJwk.kid = "workbench-audit-key"; publicJwk.alg = "RS256"; publicJwk.use = "sig";
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url) === "https://auth-workbench-audit.example/api/oidc/jwks" ? Response.json({ keys: [publicJwk] }) : Response.json({}, { status: 404 });
  try {
    const issuer = "https://auth-workbench-audit.example", audience = "workbench-client";
    const claims = { iss: issuer, sub: "auth-user", aud: audience, azp: audience, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, token_use: "access", scope: "openid email panigale_superadmin", panigale_superadmin: true, mfa_verified: true, email: "admin@example.com", email_verified: true };
    const valid = await signedToken(pair.privateKey, claims);
    assert.equal((await verifyWorkbenchAccessToken(valid, { issuer, audience })).subject, "auth-user");
    for (const bad of [{ ...claims, aud: "other-client" }, { ...claims, token_use: "id" }, { ...claims, scope: "openid email" }, { ...claims, mfa_verified: false }, { ...claims, email_verified: false }]) {
      const badToken = await signedToken(pair.privateKey, bad);
      await assert.rejects(() => verifyWorkbenchAccessToken(badToken, { issuer, audience }), error => error instanceof Response && error.status === 401);
    }
    await assert.rejects(() => verifyWorkbenchAccessToken(`${valid.slice(0, -3)}abc`, { issuer, audience }), error => error instanceof Response && error.status === 401);
  } finally { globalThis.fetch = oldFetch; }
});
