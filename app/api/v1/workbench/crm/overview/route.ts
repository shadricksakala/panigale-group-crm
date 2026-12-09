import { env } from "cloudflare:workers";
import { crmContext } from "../../../../../../lib/server/crm.mjs";
import { findWorkbenchCrmUser, createWorkbenchCrmReadHandler, readWorkbenchCrmOverview } from "../../../../../../lib/server/workbench-read.mjs";
import { verifyWorkbenchAccessToken } from "../../../../../../lib/server/panigale-auth.mjs";

type WorkbenchPrincipal = { issuer: string; subject: string; email: string; scopes: string[] };
type CrmUser = { id: string; email: string; name: string | null };
type CrmContext = { tenantId: string; tenant: unknown; unitIds: string[]; units: Array<{ id: string; name: string; slug: string }> };

export async function GET(request: Request) {
  const issuer = String(env.AUTH_ISSUER || "https://auth.panigale.tech").replace(/\/$/, "");
  try {
    const url = new URL(issuer);
    if ((url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") || !url.host) throw new Error("invalid issuer");
  } catch {
    return Response.json({ error: "Workbench CRM access is not configured." }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  const handler = createWorkbenchCrmReadHandler({
    clientId: String(env.CRM_WORKBENCH_OIDC_CLIENT_ID || "").trim(),
    issuer,
    verifyAccessToken: verifyWorkbenchAccessToken,
    findUser: (principal: WorkbenchPrincipal) => findWorkbenchCrmUser(env.CRM_DB, principal),
    getContext: (userId: string, tenantId: string) => crmContext(env.CRM_DB, userId, tenantId),
    readOverview: (context: CrmContext, unitId: string) => readWorkbenchCrmOverview(env.CRM_DB, context, unitId),
    audit: (user: CrmUser, context: CrmContext, unitId: string) => env.CRM_DB.prepare(
      "INSERT INTO crm_audit_events(id,tenant_id,unit_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,'crm.workbench.read','analytics',?,?)",
    ).bind(crypto.randomUUID(), context.tenantId, unitId || null, user.id, unitId || context.tenantId, JSON.stringify({ resource: "overview", unitCount: unitId ? 1 : context.unitIds.length })).run(),
  });
  return handler(request);
}
