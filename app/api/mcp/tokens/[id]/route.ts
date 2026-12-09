import { env } from "cloudflare:workers";
import { assertCrmMutation, getPanigaleCrmUser } from "../../../../../lib/server/panigale-auth.mjs";
import { revokeCrmMcpToken } from "../../../../../lib/server/crm-mcp-auth.mjs";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    await assertCrmMutation(request, env);
    const user = await getPanigaleCrmUser(request, env);
    if (!user) return Response.json({ error: "Sign in to manage MCP keys." }, { status: 401, headers: { "cache-control": "no-store" } });
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "MCP key not found." }, { status: 404, headers: { "cache-control": "no-store" } });
    const revoked = await revokeCrmMcpToken(env.CRM_DB, user.id, id);
    if (!revoked) return Response.json({ error: "MCP key not found or already revoked." }, { status: 404, headers: { "cache-control": "no-store" } });
    return Response.json({ revoked: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Response) return Response.json({ error: "The MCP key request was rejected." }, { status: error.status, headers: { "cache-control": "no-store" } });
    console.error("crm_mcp_key_revoke_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return Response.json({ error: "Unable to revoke the MCP key." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
