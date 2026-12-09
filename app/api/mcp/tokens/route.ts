import { env } from "cloudflare:workers";
import { assertCrmMutation, getPanigaleCrmUser } from "../../../../lib/server/panigale-auth.mjs";
import { crmContext } from "../../../../lib/server/crm.mjs";
import { createCrmMcpToken, listCrmMcpTokens } from "../../../../lib/server/crm-mcp-auth.mjs";

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

async function fail(error: unknown, fallback: string) {
  if (error instanceof Response) {
    const message = error.status < 500 ? await error.text() : fallback;
    return json({ error: message || fallback }, error.status);
  }
  console.error("crm_mcp_key_management_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
  return json({ error: fallback }, 500);
}

export async function GET(request: Request) {
  try {
    const user = await getPanigaleCrmUser(request, env);
    if (!user) return json({ error: "Sign in to manage MCP keys." }, 401);
    return json({ tokens: await listCrmMcpTokens(env.CRM_DB, user.id) });
  } catch (error) {
    return await fail(error, "Unable to load MCP keys.");
  }
}

export async function POST(request: Request) {
  try {
    await assertCrmMutation(request, env);
    const user = await getPanigaleCrmUser(request, env);
    if (!user) return json({ error: "Sign in to manage MCP keys." }, 401);
    const context = await crmContext(env.CRM_DB, user.id);
    if (!context.tenant) return json({ error: "An active CRM membership is required to create an MCP key." }, 403);
    let input: unknown;
    try {
      input = await request.json();
    } catch {
      return json({ error: "A valid JSON object is required." }, 400);
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "A JSON object is required." }, 400);
    const name = (input as Record<string, unknown>).name;
    if (typeof name !== "string") return json({ error: "Name this MCP key." }, 400);
    return json(await createCrmMcpToken(env.CRM_DB, user.id, name), 201);
  } catch (error) {
    return await fail(error, "Unable to create an MCP key.");
  }
}
