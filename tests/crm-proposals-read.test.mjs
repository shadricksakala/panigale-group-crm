import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readCrmResource } from "../lib/server/crm.mjs";

test("proposal reads work with the proposal schema, which has no owner_user_id", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE crm_units (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE crm_users (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE crm_companies (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, unit_id TEXT NOT NULL,
      name TEXT NOT NULL, industry TEXT
    );
    CREATE TABLE crm_contacts (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, unit_id TEXT NOT NULL, name TEXT NOT NULL
    );
    CREATE TABLE crm_leads (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, unit_id TEXT NOT NULL, title TEXT NOT NULL
    );
    CREATE TABLE crm_proposals (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, unit_id TEXT NOT NULL,
      company_id TEXT, contact_id TEXT, lead_id TEXT, title TEXT NOT NULL,
      amount_minor INTEGER, currency TEXT NOT NULL, status TEXT NOT NULL, valid_until TEXT,
      created_by TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    INSERT INTO crm_units VALUES ('unit-1', 'Euroza Consultancy');
    INSERT INTO crm_companies VALUES ('company-1', 'tenant-1', 'unit-1', 'Example Client', 'Consulting');
    INSERT INTO crm_proposals VALUES (
      'proposal-1', 'tenant-1', 'unit-1', 'company-1', NULL, NULL, 'Advisory proposal',
      120000, 'ZMW', 'draft', NULL, 'user-1', 'user-1', CURRENT_TIMESTAMP
    );
  `);

  const db = {
    prepare(sql) {
      let bindings = [];
      return {
        bind(...values) {
          bindings = values;
          return this;
        },
        async all() {
          return { results: database.prepare(sql).all(...bindings) };
        },
      };
    },
  };
  const context = {
    tenantId: "tenant-1",
    unitIds: ["unit-1"],
    units: [{ id: "unit-1", can_view_financials: 1 }],
    superadmin: false,
  };

  const proposals = await readCrmResource(db, context, "proposals", "unit-1");

  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].title, "Advisory proposal");
  assert.equal(proposals[0].company_name, "Example Client");
  assert.equal(proposals[0].amount_minor, 120000);
  assert.equal(Object.hasOwn(proposals[0], "owner_name"), false);
  database.close();
});
