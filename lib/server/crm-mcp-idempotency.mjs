const WRITE_TOOLS = new Set([
  "crm_create_record", "crm_update_record", "crm_archive_record", "crm_manage_pipeline_stage",
  "crm_manage_team_access", "crm_replace_project_team", "crm_manage_business_unit",
]);
const SECRET_KEY = /(authorization|cookie|token|secret|password|credential|mfa|otp|payment.?key|api.?key)/i;

async function digest(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, SECRET_KEY.test(key) ? "[REDACTED]" : redact(child)]));
  return value;
}

function jsonError(message, status) {
  return Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

export async function handleCrmMcpGatewayIdempotency(db, user, request, dispatch) {
  if (!user.mcpGateway) return dispatch(request);
  let message;
  try { message = await request.clone().json(); } catch { return dispatch(request); }
  const params = message?.params && typeof message.params === "object" ? message.params : {};
  const tool = String(params.name || "");
  if (message?.method !== "tools/call" || !WRITE_TOOLS.has(tool)) return dispatch(request);
  const key = request.headers.get("idempotency-key") || "";
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) return jsonError("Gateway write calls require a valid Idempotency-Key.", 400);
  const tenantId = user.mcpGateway.organizationId;
  const keyHash = await digest(key);
  const requestHash = await digest(JSON.stringify(canonical({ name: tool, arguments: params.arguments || {} })));
  const inserted = await db.prepare(`INSERT OR IGNORE INTO crm_mcp_gateway_idempotency
    (agent_id,tenant_id,key_hash,request_hash,state) VALUES(?,?,?,?,'processing')`)
    .bind(user.mcpGateway.agentId, tenantId, keyHash, requestHash).run();
  if (!inserted.meta?.changes) {
    const prior = await db.prepare(`SELECT request_hash,state,response_json,response_status,response_content_type
      FROM crm_mcp_gateway_idempotency WHERE agent_id=? AND tenant_id=? AND key_hash=?`)
      .bind(user.mcpGateway.agentId, tenantId, keyHash).first();
    if (!prior || prior.request_hash !== requestHash) return jsonError("Idempotency-Key was already used for a different request.", 409);
    if (prior.state !== "complete" || !prior.response_json) return jsonError("The matching write is still processing or has an unresolved outcome. Check CRM activity before retrying with a new key.", 409);
    let replay;
    try { replay = JSON.parse(prior.response_json); } catch { return jsonError("The stored retry result is unavailable. Check CRM activity before retrying.", 409); }
    replay.id = message.id ?? null;
    return Response.json(replay, { status: Number(prior.response_status || 200), headers: { "cache-control": "no-store", "content-type": String(prior.response_content_type || "application/json") } });
  }

  const response = await dispatch(request);
  const raw = await response.clone().text();
  let stored;
  try {
    const parsed = JSON.parse(raw);
    stored = JSON.stringify(redact(parsed));
  } catch {
    const rpcId = message.id ?? null;
    stored = JSON.stringify({ jsonrpc: "2.0", id: rpcId, result: { isError: true, content: [{ type: "text", text: "The write completed, but its response could not be safely cached. Check CRM activity before retrying." }] } });
  }
  await db.prepare(`UPDATE crm_mcp_gateway_idempotency SET state='complete',response_json=?,response_status=?,response_content_type=?
    WHERE agent_id=? AND tenant_id=? AND key_hash=? AND state='processing'`)
    .bind(stored, response.status, response.headers.get("content-type") || "application/json", user.mcpGateway.agentId, tenantId, keyHash).run();
  return new Response(stored, { status: response.status, headers: { "cache-control": "no-store", "content-type": response.headers.get("content-type") || "application/json" } });
}
