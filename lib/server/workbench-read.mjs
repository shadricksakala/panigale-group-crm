const JSON_HEADERS = { "cache-control": "no-store" };

function json(data, status = 200) { return Response.json(data, { status, headers: JSON_HEADERS }); }

export async function findWorkbenchCrmUser(db, principal) {
  if (!principal?.issuer || !principal?.subject || !principal?.email) return null;
  const user = await db.prepare("SELECT id,issuer,subject,email,name,status FROM crm_users WHERE issuer=? AND subject=?")
    .bind(principal.issuer, principal.subject).first();
  if (!user || user.status !== "active" || String(user.email).trim().toLowerCase() !== principal.email) return null;
  return user;
}

/** Return aggregate CRM analytics only for units the CRM identity can already access. */
export async function readWorkbenchCrmOverview(db, context, unitId = "") {
  if (!context?.tenantId || !Array.isArray(context.unitIds)) throw new Response("CRM workspace access is required.", { status: 403 });
  if (unitId && !context.unitIds.includes(unitId)) throw new Response("You do not have access to this business unit.", { status: 403 });
  const ids = unitId ? [unitId] : context.unitIds;
  const units = (context.units || []).filter(unit => ids.includes(unit.id));
  if (!ids.length) return { tenant: context.tenant, units: [] };
  const slots = ids.map(() => "?").join(",");
  const args = [context.tenantId, ...ids];
  const countByUnit = async (table, where = "") => {
    const rows = await db.prepare(`SELECT unit_id,COUNT(*) AS count FROM ${table} WHERE tenant_id=? AND unit_id IN (${slots})${where} GROUP BY unit_id`).bind(...args).all();
    return new Map((rows.results || []).map(row => [row.unit_id, Number(row.count || 0)]));
  };
  const [companies, contacts, openLeads, activeProjects, openTasks] = await Promise.all([
    countByUnit("crm_companies", " AND status NOT IN ('inactive','archived')"),
    countByUnit("crm_contacts", " AND status NOT IN ('inactive','archived')"),
    countByUnit("crm_leads", " AND stage NOT IN ('won','lost')"),
    countByUnit("crm_projects", " AND status IN ('planned','active','on_hold')"),
    countByUnit("crm_activities", " AND status='open' AND kind IN ('task','follow_up')"),
  ]);
  return {
    tenant: context.tenant,
    units: units.map(unit => ({
      id: unit.id, name: unit.name, slug: unit.slug,
      metrics: {
        companies: companies.get(unit.id) || 0,
        contacts: contacts.get(unit.id) || 0,
        openLeads: openLeads.get(unit.id) || 0,
        activeProjects: activeProjects.get(unit.id) || 0,
        openTasks: openTasks.get(unit.id) || 0,
      },
    })),
  };
}

export function createWorkbenchCrmReadHandler({ clientId, issuer, verifyAccessToken, findUser, getContext, readOverview, audit }) {
  return async function handle(request) {
    if (!clientId || !issuer) return json({ error: "Workbench CRM access is not configured." }, 503);
    if (request.method !== "GET") return json({ error: "This endpoint is read-only." }, 405);
    const match = (request.headers.get("authorization") || "").match(/^Bearer ([A-Za-z0-9._~-]{1,8192})$/);
    if (!match) return json({ error: "A valid Panigale Auth superadmin access token is required." }, 401);
    let principal;
    try { principal = await verifyAccessToken(match[1], { issuer, audience: clientId }); }
    catch (error) {
      const status = error instanceof Response && error.status >= 400 && error.status < 500 ? error.status : 503;
      return json({ error: status === 401 ? "A valid Panigale Auth superadmin access token is required." : "Workbench CRM access is unavailable." }, status);
    }
    if (!principal?.subject || !principal?.email || !principal?.scopes?.includes("panigale_superadmin")) return json({ error: "A valid Panigale Auth superadmin access token is required." }, 401);
    const url = new URL(request.url), tenantId = url.searchParams.get("tenantId") || "", unitId = url.searchParams.get("unitId") || "";
    if ([tenantId, unitId].some(value => value.length > 128)) return json({ error: "The CRM workspace or unit is invalid." }, 400);
    try {
      const user = await findUser({ ...principal, issuer });
      if (!user) return json({ error: "This identity does not have active CRM access." }, 403);
      const context = await getContext(user.id, tenantId);
      if (!context?.tenant) return json({ error: "This identity does not have access to that CRM workspace." }, 403);
      const overview = await readOverview(context, unitId);
      await audit(user, context, unitId);
      return json(overview);
    } catch (error) {
      const status = error instanceof Response && error.status >= 400 && error.status < 500 ? error.status : 503;
      return json({ error: status === 403 ? "CRM workspace or unit access is not granted." : "CRM analytics are temporarily unavailable." }, status);
    }
  };
}
