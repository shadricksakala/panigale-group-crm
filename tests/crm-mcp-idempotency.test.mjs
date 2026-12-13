import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleCrmMcpGatewayIdempotency } from "../lib/server/crm-mcp-idempotency.mjs";

function createDb() {
  const database = new DatabaseSync(":memory:");
  database.exec(`CREATE TABLE crm_mcp_gateway_idempotency (
    agent_id TEXT NOT NULL, tenant_id TEXT NOT NULL, key_hash TEXT NOT NULL, request_hash TEXT NOT NULL,
    state TEXT NOT NULL, response_json TEXT, response_status INTEGER, response_content_type TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(agent_id,tenant_id,key_hash)
  );`);
  const db = {
    prepare(sql) {
      let bindings = [];
      return {
        bind(...values) { bindings = values; return this; },
        async first() { return database.prepare(sql).get(...bindings) || null; },
        async run() { const result = database.prepare(sql).run(...bindings); return { meta: { changes: Number(result.changes) } }; },
      };
    },
    close() { database.close(); },
  };
  return { db, database };
}

function writeRequest(id, args, key = "crm-write-order-0001") {
  return new Request("https://crm.example/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "crm_create_record", arguments: args } }),
  });
}

test("Auth gateway write retries replay the first result and reject key reuse with different arguments", async () => {
  const { db, database } = createDb();
  const user = { id: "crm-user", mcpGateway: { agentId: "auth-agent", organizationId: "tenant-a", toolNames: ["crm_create_record"] } };
  let executions = 0;
  const dispatch = async () => {
    executions++;
    return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "created" }], access_token: "must-not-be-cached" } });
  };
  try {
    const first = await handleCrmMcpGatewayIdempotency(db, user, writeRequest(1, { resource: "contacts", data: { name: "Ada" }, confirm: true }), dispatch);
    const firstBody = await first.json();
    assert.equal(firstBody.result.access_token, "[REDACTED]");

    const replay = await handleCrmMcpGatewayIdempotency(db, user, writeRequest(2, { confirm: true, data: { name: "Ada" }, resource: "contacts" }), dispatch);
    const replayBody = await replay.json();
    assert.equal(replayBody.id, 2);
    assert.equal(replayBody.result.content[0].text, "created");
    assert.equal(executions, 1);

    const conflict = await handleCrmMcpGatewayIdempotency(db, user, writeRequest(3, { resource: "contacts", data: { name: "Grace" }, confirm: true }), dispatch);
    assert.equal(conflict.status, 409);
    assert.equal(executions, 1);
    assert.equal(database.prepare("SELECT state FROM crm_mcp_gateway_idempotency").get().state, "complete");
  } finally { db.close(); }
});

test("Auth gateway write calls fail without an idempotency key and strand uncertain outcomes safely", async () => {
  const { db, database } = createDb();
  const user = { id: "crm-user", mcpGateway: { agentId: "auth-agent", organizationId: "tenant-a", toolNames: ["crm_create_record"] } };
  const missing = await handleCrmMcpGatewayIdempotency(db, user, writeRequest(1, { resource: "contacts", data: {}, confirm: true }, ""), async () => Response.json({}));
  assert.equal(missing.status, 400);
  const interrupted = writeRequest(2, { resource: "contacts", data: { name: "Ada" }, confirm: true }, "crm-write-order-0002");
  await assert.rejects(handleCrmMcpGatewayIdempotency(db, user, interrupted, async () => { throw new Error("connection closed after dispatch"); }));
  const retry = await handleCrmMcpGatewayIdempotency(db, user, writeRequest(3, { resource: "contacts", data: { name: "Ada" }, confirm: true }, "crm-write-order-0002"), async () => { throw new Error("must not dispatch twice"); });
  assert.equal(retry.status, 409);
  assert.equal(database.prepare("SELECT state FROM crm_mcp_gateway_idempotency WHERE key_hash IS NOT NULL").get().state, "processing");
  db.close();
});
