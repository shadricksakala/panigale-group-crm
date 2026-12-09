import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { authenticateCrmMcpToken, createCrmMcpToken, revokeCrmMcpToken } from "../lib/server/crm-mcp-auth.mjs";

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
