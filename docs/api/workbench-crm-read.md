# Workbench CRM read API

`GET /api/v1/workbench/crm/overview` exposes aggregate CRM dashboard counts to Panigale Agent Workbench. It returns the selected tenant's accessible unit names and counts for active companies, contacts, open leads, active projects, and open tasks. It does not return customer records, contact details, financial values, notes, documents, or email.

The endpoint is disabled while `CRM_WORKBENCH_OIDC_CLIENT_ID` is unset. Do not set it until Panigale Auth has a dedicated Workbench app registration and its exact client ID, callback, and requested scope have been verified. This repo does not register the Auth app, modify Auth configuration, or enable production access.

## Auth contract

Workbench must send a short-lived Panigale Auth **access token** using `Authorization: Bearer <access_token>`. CRM verifies the RS256 signature from the configured Auth issuer's JWKS, exact `iss`, exact single `aud` equal to `CRM_WORKBENCH_OIDC_CLIENT_ID`, expiry and not-before times, `token_use=access`, verified email, and the `openid email panigale_superadmin` scopes plus `panigale_superadmin: true` and `mfa_verified: true` claims. The Auth OIDC contract issues the superadmin claim only to an active Auth superadmin with verified MFA. ID tokens, other app audiences, or ordinary user access tokens are rejected.

After Auth verification, CRM matches the exact issuer and subject to an active local CRM user and applies the CRM user's own tenant and business-unit access. An Auth superadmin token alone does not grant CRM workspace membership. Tenant and unit query parameters are selectors only; CRM verifies each against the local grants before reading data. Existing CRM superadmin membership sees all active units in that CRM tenant; other CRM roles remain limited to their explicit CRM unit grants.

Auth currently issues these tokens for five minutes. CRM records an append-only audit event containing the CRM actor, selected tenant/unit and aggregate endpoint name; it does not record token contents or CRM records. Workbench should call this API server-to-server and must not expose the bearer token to its browser or model context. Auth logout/revocation may not immediately invalidate an already issued access token; token expiry remains the upper bound for a token already issued.

## Request

```http
GET /api/v1/workbench/crm/overview?tenantId=<crm-tenant-id>&unitId=<crm-unit-id>
Authorization: Bearer <access_token>
```

Both selectors are optional. Omitting `tenantId` uses the user's first active CRM membership; omitting `unitId` returns counts for all active units the user may access in that tenant. The endpoint has no write methods. Responses use `Cache-Control: no-store`.

```json
{
  "tenant": { "id": "...", "name": "...", "slug": "...", "role": "superadmin" },
  "units": [{
    "id": "...",
    "name": "PaniPay",
    "slug": "panipay",
    "metrics": {
      "companies": 12,
      "contacts": 19,
      "openLeads": 4,
      "activeProjects": 3,
      "openTasks": 5
    }
  }]
}
```

## Errors

- `503`: integration is not configured, or Auth signing keys/CRM reads are unavailable.
- `401`: missing, invalid, expired, wrong-audience token or missing Auth superadmin/MFA claims.
- `403`: the identity has no active CRM membership or lacks the requested tenant/unit grant.
- `405`: method is not `GET`.
