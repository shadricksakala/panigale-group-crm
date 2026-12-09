const TOKEN_PREFIX = "pg_crm_mcp_";
const TOKEN_LIFETIME_DAYS = 90;
const MAX_ACTIVE_TOKENS = 10;

async function digest(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `${TOKEN_PREFIX}${btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

export async function createCrmMcpToken(db, userId, name) {
  const label = typeof name === "string" ? name.trim().slice(0, 100) : "";
  if (label.length < 2) throw new Response("Give this key a name with at least two characters.", { status: 400 });

  const active = await db.prepare(`SELECT COUNT(*) AS count FROM crm_mcp_tokens
    WHERE user_id=? AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP`).bind(userId).first();
  if (Number(active?.count || 0) >= MAX_ACTIVE_TOKENS) {
    throw new Response(`A maximum of ${MAX_ACTIVE_TOKENS} active MCP keys is allowed. Revoke an old key first.`, { status: 409 });
  }

  const token = randomToken();
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO crm_mcp_tokens(id,user_id,token_hash,name,expires_at)
    VALUES(?,?,?,?,datetime('now','+${TOKEN_LIFETIME_DAYS} days'))`)
    .bind(id, userId, await digest(token), label).run();
  const row = await db.prepare("SELECT expires_at FROM crm_mcp_tokens WHERE id=? AND user_id=?").bind(id, userId).first();
  return { id, name: label, token, expiresAt: row.expires_at };
}

export async function listCrmMcpTokens(db, userId) {
  const { results = [] } = await db.prepare(`SELECT id,name,created_at,expires_at,last_used_at
    FROM crm_mcp_tokens WHERE user_id=? AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP
    ORDER BY created_at DESC`).bind(userId).all();
  return results;
}

export async function revokeCrmMcpToken(db, userId, id) {
  const result = await db.prepare(`UPDATE crm_mcp_tokens SET revoked_at=CURRENT_TIMESTAMP
    WHERE id=? AND user_id=? AND revoked_at IS NULL`).bind(id, userId).run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function authenticateCrmMcpToken(db, request) {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer (pg_crm_mcp_[A-Za-z0-9_-]{43})$/.exec(authorization);
  if (!match) throw new Response("A valid CRM MCP bearer key is required.", { status: 401, headers: { "www-authenticate": 'Bearer realm="Panigale CRM MCP"' } });

  const tokenHash = await digest(match[1]);
  const user = await db.prepare(`SELECT u.id,u.email,u.name,u.issuer,u.subject
    FROM crm_mcp_tokens t JOIN crm_users u ON u.id=t.user_id
    WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>CURRENT_TIMESTAMP AND u.status='active'`)
    .bind(tokenHash).first();
  if (!user) throw new Response("This CRM MCP key is invalid, expired, or revoked.", { status: 401, headers: { "www-authenticate": 'Bearer realm="Panigale CRM MCP"' } });

  await db.prepare("UPDATE crm_mcp_tokens SET last_used_at=CURRENT_TIMESTAMP WHERE token_hash=?").bind(tokenHash).run();
  return user;
}
