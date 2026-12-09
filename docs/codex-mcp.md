# Connect Codex to Panigale CRM

The CRM provides a Streamable HTTP MCP endpoint at `https://crm.panigale.tech/api/mcp`. It supports Codex bearer-token authentication and exposes core CRM records, reports, pipeline, team access, project membership, and business-unit tools.

## Create a personal key

1. Sign in to `https://crm.panigale.tech`.
2. Open **Codex MCP keys** in the CRM navigation, or go to `/crm/mcp`.
3. Give the key a descriptive name for this Codex installation and create it.
4. Copy the key immediately. The CRM stores only its SHA-256 hash and will not display it again.
5. Store it in an OS-managed secret store or environment variable named `PANIGALE_CRM_MCP_TOKEN`. Do not email it, paste it into chat, commit it, or put it directly in `config.toml`.

Each user creates their own key after signing in with Panigale Auth. The CRM never creates a key for another person. A key does not grant access on its own: every call resolves the key to its CRM user and re-checks active membership, business-unit grants, financial visibility, and role permissions. It expires after 90 days; up to 10 active keys per user are allowed. Revoke a key from **Codex MCP keys** immediately if it may have been exposed.

## Configure Codex

Add this to `~/.codex/config.toml` (or the equivalent Codex configuration for your OS):

```toml
[mcp_servers.panigale_crm]
url = "https://crm.panigale.tech/api/mcp"
bearer_token_env_var = "PANIGALE_CRM_MCP_TOKEN"
```

Set `PANIGALE_CRM_MCP_TOKEN` from your secret manager in the environment used to launch Codex, then restart Codex. The key itself must not appear in the TOML file.

## Available tools

- `crm_get_context` — inspect the current user's authorized workspaces, roles, units, and financial visibility.
- `crm_list_records` — read companies, contacts, leads, activities, projects, milestones, deliverables, risks, proposals, templates, documents metadata, invoices, payments, units, stages, memberships, project teams, versions, dashboard, and reports. The CRM applies its existing row and financial visibility rules.
- `crm_create_record`, `crm_update_record`, `crm_archive_record` — create, update, and soft-archive CRM records using the same validators, role checks, and audit paths as the CRM application. Changes require `confirm=true`.
- `crm_manage_pipeline_stage` — create, update, and archive stages as an authorized unit manager or superadmin.
- `crm_manage_team_access` — grant or revoke member/unit access as an authorized administrator. Access changes require `confirm=true`.
- `crm_replace_project_team` — replace project membership as an authorized manager.
- `crm_manage_business_unit` — create or deactivate a business unit as a CRM superadmin.

Record reads are written to the CRM audit trail; mutations use the existing CRM write audit events. Key creation, use, and revocation are tracked in the token table without recording the secret. The server does not expose direct database access or bypass CRM permissions. Maintenance read-only mode blocks MCP mutations.

This core MCP scope does not return document file contents, send email, execute PaniPay collection actions, or access Google integrations. CRM email delivery is separately configured and currently disabled in production. Data returned by MCP is available to the connected Codex/model provider, so only connect from an account and environment authorized to process that CRM data.

## Teammate setup

Temwani must already have an active CRM membership. Send him these instructions, not your key: sign in to the CRM, open `/crm/mcp`, create a personal key, and add the endpoint/config above to his Codex setup. His token inherits only his own current CRM grants. He can revoke it himself after use or any time it is no longer needed.
