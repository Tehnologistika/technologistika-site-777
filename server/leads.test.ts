import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDN } from "../shared/pdn.ts";
import {
  listLeads,
  openLeadsDb,
  parseLeadBody,
  purgeExpired,
  saveLead,
} from "./leads.ts";

const db = openLeadsDb(path.join(mkdtempSync(path.join(tmpdir(), "leads-")), "leads.sqlite"));

const sample = {
  from: "Москва",
  to: "Казань",
  carModel: "Toyota Camry",
  carYear: "2019",
  driveStatus: "yes",
  readyDate: "2026-12-01",
  name: "Иван",
  phone: "+7 916 000-00-00",
  comment: "Позвоните после 18",
  consent: true,
  consentTextVersion: PDN.consentCheckboxVersion,
};

const missingConsent = parseLeadBody({ ...sample, consent: false });
assert.equal(missingConsent.ok, false);

const parsed = parseLeadBody(sample);
assert.equal(parsed.ok, true);
if (!parsed.ok) throw new Error("expected lead");

const publicId = saveLead(db, parsed.lead, new Date("2026-11-17T12:00:00.000Z"));
assert.equal(publicId, "T-0001");

const [row] = listLeads(db);
assert.equal(row.publicId, "T-0001");
assert.equal(row.name, "Иван");
assert.equal(row.phone, "+7 916 000-00-00");
assert.equal(row.consentText, PDN.consentCheckboxText);
assert.equal(row.consentTextVersion, PDN.consentCheckboxVersion);
assert.equal(row.consentAt, "2026-11-17T12:00:00.000Z");
assert.equal(row.policyVersion, PDN.policyVersion);

const removed = purgeExpired(db, 183, new Date("2027-06-01T00:00:00.000Z"));
assert.equal(removed, 1);
assert.equal(listLeads(db).length, 0);

db.close();
console.log("leads tests ok");
