import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import {
  archiveCrmRecord, archiveCrmStage, createCrmRecord, createCrmStage, createCrmUnit,
  crmContext, deactivateCrmUnit, grantCrmMember, readCrmResource, replaceCrmProjectMembers,
  revokeCrmMember, updateCrmRecord, updateCrmStage,
} from "./crm.mjs";

const READ_RESOURCES = [
  "companies", "contacts", "leads", "activities", "projects", "milestones", "deliverables",
  "project_risks", "proposals", "proposal_templates", "documents", "invoices", "payments",
  "units", "stages", "members", "project_members", "proposal_versions", "document_versions",
  "document_access", "dashboard", "reports",
];
const CREATE_RESOURCES = [
  "companies", "contacts", "leads", "activities", "projects", "milestones", "deliverables",
  "project_risks", "proposals", "proposal_templates", "invoices", "payments",
];
const UPDATE_RESOURCES = [
  "companies", "contacts", "leads", "activities", "projects", "milestones", "deliverables",
  "project_risks", "proposals", "proposal_templates", "invoices",
];
const ARCHIVE_RESOURCES = [
  "companies", "contacts", "leads", "activities", "projects", "proposals", "proposal_templates",
  "documents", "invoices", "project_risks",
];
const resourceSchema = z.enum(READ_RESOURCES);

function toolResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

async function toolError(error, operation) {
  if (error instanceof Response) {
    const text = error.status >= 500 ? "The CRM operation failed. Check the CRM and retry." : await error.text();
    return { content: [{ type: "text", text: text || "The CRM operation failed." }], isError: true };
  }
  console.error("crm_mcp_tool_failed", { operation, errorName: error instanceof Error ? error.name : "UnknownError" });
  return { content: [{ type: "text", text: "The CRM operation failed. Check the CRM and retry." }], isError: true };
}

function registerTool(server, name, config, handler, allowedToolNames = null) {
  if (allowedToolNames && !allowedToolNames.includes(name)) return;
  server.registerTool(name, config, async args => {
    try {
      return toolResult(await handler(args));
    } catch (error) {
      return await toolError(error, name);
    }
  });
}

export function createCrmMcpServer(db, user, readOnly = false, allowedToolNames = null) {
  const server = new McpServer({
    name: "panigale-crm",
    version: "1.0.0",
  }, {
    instructions: "Use only the current user's CRM access. Never infer or request broader access. Reads are tenant- and unit-scoped and financial values follow existing grants. Mutations require confirm=true, are audited by CRM, and may be denied by CRM role rules. Never email or expose bearer keys.",
    maxToolInputElements: 1000,
  });

  async function getContext(tenantId) {
    const context = await crmContext(db, user.id, tenantId || "");
    if (!context.tenant) throw new Response("This account has no active CRM workspace membership.", { status: 403 });
    return context;
  }

  function requireWritable() {
    if (readOnly) throw new Response("The CRM is in read-only maintenance mode.", { status: 503 });
  }

  async function auditRead(context, resource, unitId) {
    await db.prepare(`INSERT INTO crm_audit_events(id,tenant_id,unit_id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,?,?,'crm.mcp.read','mcp',?,?)`)
      .bind(crypto.randomUUID(), context.tenantId, unitId || null, user.id, resource, JSON.stringify({ resource }))
      .run();
  }

  registerTool(server, "crm_get_context", {
    description: "Get the authenticated CRM user's workspace memberships, role, available business units, and financial visibility. Optional tenantId selects a workspace the user already belongs to.",
    inputSchema: { tenantId: z.string().optional() },
  }, async ({ tenantId }) => {
    const context = await crmContext(db, user.id, tenantId || "");
    return {
      user: { id: user.id, name: user.name, email: user.email, issuer: user.issuer, subject: user.subject },
      memberships: user.mcpGateway && context.tenant
        ? [{ id: context.tenant.id, name: context.tenant.name, slug: context.tenant.slug, role: context.tenant.role }]
        : context.memberships,
      tenant: context.tenant,
      role: context.role,
      units: context.units,
    };
  }, allowedToolNames);

  registerTool(server, "crm_list_records", {
    description: "Read a CRM resource within the user's existing tenant, unit, role, and financial permissions. Results are limited to 100 rows; optional query matches returned fields.",
    inputSchema: {
      resource: resourceSchema,
      tenantId: z.string().optional(),
      unitId: z.string().optional(),
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      documentGroupId: z.string().optional(),
    },
  }, async ({ resource, tenantId, unitId, query, limit, documentGroupId }) => {
    const context = await getContext(tenantId);
    const rows = await readCrmResource(db, context, resource, unitId || "", documentGroupId || "");
    await auditRead(context, resource, unitId || "");
    const matching = query
      ? rows.filter(row => JSON.stringify(row).toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      : rows;
    return { resource, count: matching.length, items: matching.slice(0, limit || 100) };
  }, allowedToolNames);

  registerTool(server, "crm_create_record", {
    description: "Create a CRM record. Requires confirm=true. CRM role, unit membership, financial visibility, validation, and audit checks are enforced.",
    inputSchema: {
      resource: z.enum(CREATE_RESOURCES),
      tenantId: z.string().optional(),
      data: z.record(z.string(), z.unknown()),
      confirm: z.literal(true),
    },
  }, async ({ resource, tenantId, data }) => {
    requireWritable();
    const context = await getContext(tenantId);
    return createCrmRecord(db, context, user, resource, data);
  }, allowedToolNames);

  registerTool(server, "crm_update_record", {
    description: "Update an existing CRM record. Requires confirm=true. CRM role, unit membership, financial visibility, validation, and audit checks are enforced.",
    inputSchema: {
      resource: z.enum(UPDATE_RESOURCES),
      tenantId: z.string().optional(),
      id: z.string().min(1).max(100),
      changes: z.record(z.string(), z.unknown()),
      confirm: z.literal(true),
    },
  }, async ({ resource, tenantId, id, changes }) => {
    requireWritable();
    const context = await getContext(tenantId);
    return updateCrmRecord(db, context, user, resource, id, changes);
  }, allowedToolNames);

  registerTool(server, "crm_archive_record", {
    description: "Archive or close an existing CRM record using the CRM's soft-archive behavior. Requires confirm=true; this does not hard-delete records.",
    inputSchema: {
      resource: z.enum(ARCHIVE_RESOURCES),
      tenantId: z.string().optional(),
      id: z.string().min(1).max(100),
      confirm: z.literal(true),
    },
  }, async ({ resource, tenantId, id }) => {
    requireWritable();
    const context = await getContext(tenantId);
    return archiveCrmRecord(db, context, user, resource, id);
  }, allowedToolNames);

  registerTool(server, "crm_manage_pipeline_stage", {
    description: "Create, update, or archive a pipeline stage. CRM requires unit-manager or superadmin permissions. All actions require confirm=true.",
    inputSchema: {
      action: z.enum(["create", "update", "archive"]),
      tenantId: z.string().optional(),
      id: z.string().optional(),
      data: z.record(z.string(), z.unknown()).optional(),
      confirm: z.literal(true),
    },
  }, async ({ action, tenantId, id, data = {} }) => {
    requireWritable();
    const context = await getContext(tenantId);
    if (action === "create") return createCrmStage(db, context, user, data);
    if (action === "update") return updateCrmStage(db, context, user, id || "", data);
    return archiveCrmStage(db, context, user, id || "");
  }, allowedToolNames);

  registerTool(server, "crm_manage_team_access", {
    description: "Grant or revoke CRM membership and business-unit access. CRM role checks apply. This changes another user's access and always requires confirm=true.",
    inputSchema: {
      action: z.enum(["grant", "revoke"]),
      tenantId: z.string().optional(),
      email: z.string().email().optional(),
      userId: z.string().optional(),
      role: z.enum(["superadmin", "unit_manager", "member"]).optional(),
      unitIds: z.array(z.string()).optional(),
      financialUnitIds: z.array(z.string()).optional(),
      confirm: z.literal(true),
    },
  }, async ({ action, tenantId, email, userId, role, unitIds, financialUnitIds }) => {
    requireWritable();
    const context = await getContext(tenantId);
    if (action === "grant") return grantCrmMember(db, context, user, { email, role, unitIds, financialUnitIds });
    if (!userId) throw new Response("userId is required to revoke membership.", { status: 400 });
    return revokeCrmMember(db, context, user, userId, unitIds || null);
  }, allowedToolNames);

  registerTool(server, "crm_replace_project_team", {
    description: "Replace the member list for a project. CRM requires unit-manager or superadmin permissions. Requires confirm=true.",
    inputSchema: {
      tenantId: z.string().optional(),
      projectId: z.string().min(1).max(100),
      userIds: z.array(z.string()).max(100),
      confirm: z.literal(true),
    },
  }, async ({ tenantId, projectId, userIds }) => {
    requireWritable();
    const context = await getContext(tenantId);
    return replaceCrmProjectMembers(db, context, user, { projectId, userIds });
  }, allowedToolNames);

  registerTool(server, "crm_manage_business_unit", {
    description: "Create or deactivate a business unit. CRM requires superadmin permission. Deactivation removes the unit from active CRM access; reactivation is not available through MCP. Requires confirm=true.",
    inputSchema: {
      action: z.enum(["create", "deactivate"]),
      tenantId: z.string().optional(),
      unitId: z.string().optional(),
      data: z.record(z.string(), z.unknown()).optional(),
      confirm: z.literal(true),
    },
  }, async ({ action, tenantId, unitId, data = {} }) => {
    requireWritable();
    const context = await getContext(tenantId);
    if (action === "create") return createCrmUnit(db, context, user, data);
    if (!unitId) throw new Response("unitId is required to deactivate a business unit.", { status: 400 });
    return deactivateCrmUnit(db, context, user, unitId);
  }, allowedToolNames);

  return server;
}
