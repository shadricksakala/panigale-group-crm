import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createCrmMcpServer } from "../lib/server/crm-mcp.mjs";

test("CRM MCP advertises scoped read, record, team, pipeline, and unit tools", async () => {
  const server = createCrmMcpServer({}, { id: "user-1", name: "Owner", email: "owner@example.com" });
  const client = new Client({ name: "crm-mcp-test", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name).sort();
    assert.deepEqual(names, [
      "crm_archive_record",
      "crm_create_record",
      "crm_get_context",
      "crm_list_records",
      "crm_manage_business_unit",
      "crm_manage_pipeline_stage",
      "crm_manage_team_access",
      "crm_replace_project_team",
      "crm_update_record",
    ]);
    assert.match(tools.find(tool => tool.name === "crm_create_record").description, /confirm=true/);
  } finally {
    await client.close();
    await server.close();
  }
});

test("Auth gateway MCP discovery exposes only the granted CRM operations", async () => {
  const server = createCrmMcpServer({}, { id: "user-1", name: "Owner", email: "owner@example.com" }, false, ["crm_get_context", "crm_list_records"]);
  const client = new Client({ name: "crm-auth-gateway-test", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ["crm_get_context", "crm_list_records"]);
  } finally {
    await client.close();
    await server.close();
  }
});

test("CRM MCP works over stateless Streamable HTTP for Codex clients", async () => {
  const db = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async all() {
          return { results: [] };
        },
      };
    },
  };
  const user = { id: "user-1", name: "Owner", email: "owner@example.com" };
  const fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const server = createCrmMcpServer(db, user);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  };
  const client = new Client({ name: "codex-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("https://crm.example/api/mcp"), { fetch });
  try {
    await client.connect(transport);
    const context = await client.callTool({ name: "crm_get_context", arguments: {} });
    assert.equal(context.isError, undefined);
    assert.match(context.content[0].text, /owner@example\.com/);
  } finally {
    await client.close();
  }
});
