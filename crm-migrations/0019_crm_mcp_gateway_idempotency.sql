CREATE TABLE crm_mcp_gateway_idempotency (
  agent_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('processing','complete')),
  response_json TEXT,
  response_status INTEGER,
  response_content_type TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(agent_id,tenant_id,key_hash)
);
