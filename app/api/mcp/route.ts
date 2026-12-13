import { env } from "cloudflare:workers";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateCrmMcpToken, requireCrmMcpWorkspacePermission } from "../../../lib/server/crm-mcp-auth.mjs";
import { createCrmMcpServer } from "../../../lib/server/crm-mcp.mjs";
import { handleCrmMcpGatewayIdempotency } from "../../../lib/server/crm-mcp-idempotency.mjs";

function errorResponse(error: unknown) {
  if (error instanceof Response) {
    const headers = new Headers(error.headers);
    headers.set("cache-control", "no-store");
    return new Response(error.body, { status: error.status, statusText: error.statusText, headers });
  }
  console.error("crm_mcp_request_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
  return Response.json({ error: "CRM MCP request failed." }, { status: 500, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    const configuredUrl = String(env.CRM_PUBLIC_URL || "");
    let publicUrl: URL;
    try {
      publicUrl = new URL(configuredUrl);
    } catch {
      return Response.json({ error: "CRM MCP is not configured." }, { status: 503, headers: { "cache-control": "no-store" } });
    }
    if ((publicUrl.protocol !== "https:" && publicUrl.hostname !== "localhost" && publicUrl.hostname !== "127.0.0.1") || !publicUrl.host) {
      return Response.json({ error: "CRM MCP requires an HTTPS public URL." }, { status: 503, headers: { "cache-control": "no-store" } });
    }
    const expectedOrigin = publicUrl.origin;
    const origin = request.headers.get("origin");
    if (origin && origin !== expectedOrigin) {
      return Response.json({ error: "Untrusted MCP request origin." }, { status: 403, headers: { "cache-control": "no-store" } });
    }
    const host = request.headers.get("host");
    if (host && host.toLowerCase() !== publicUrl.host.toLowerCase()) {
      return Response.json({ error: "Untrusted MCP request host." }, { status: 403, headers: { "cache-control": "no-store" } });
    }

    const user = await authenticateCrmMcpToken(env.CRM_DB, request, env);
    const authorizedRequest = await requireCrmMcpWorkspacePermission(env.CRM_DB, user, request) || request;
    const server = createCrmMcpServer(env.CRM_DB, user, env.CRM_READ_ONLY_MODE === "true", user.mcpGateway?.toolNames || null);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: 512 * 1024,
    });
    await server.connect(transport);
    const response = await handleCrmMcpGatewayIdempotency(env.CRM_DB, user, authorizedRequest, (requestToDispatch: Request) => transport.handleRequest(requestToDispatch));
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    return errorResponse(error);
  }
}

function methodNotAllowed() {
  return Response.json({ error: "Use POST for MCP requests." }, {
    status: 405,
    headers: { allow: "POST", "cache-control": "no-store" },
  });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
