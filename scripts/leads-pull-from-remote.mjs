// Забирает заявки из хранилища на Яндексе в локальную SQLite (для отката). Печатает только количества.
// Окружение: LEADS_API_URL, LEADS_ADMIN_TOKEN, LEADS_DB_PATH. Токен не печатается.
import { DatabaseSync } from "node:sqlite";

const base = (process.env.LEADS_API_URL ?? "").trim().replace(/\/+$/, "");
const token = (process.env.LEADS_ADMIN_TOKEN ?? "").trim();
const dbPath = (process.env.LEADS_DB_PATH ?? "").trim();
if (!base || !token || !dbPath) {
  console.error("pull: LEADS_API_URL, LEADS_ADMIN_TOKEN and LEADS_DB_PATH are required");
  process.exit(2);
}
const res = await fetch(`${base}/v1/admin/leads?limit=5000`, {
  headers: { Authorization: `Bearer ${token}` },
  signal: AbortSignal.timeout(20000),
});
if (!res.ok) {
  console.error(`pull: remote answered http ${res.status}`);
  process.exit(3);
}
const { leads } = await res.json();
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000");
const insert = db.prepare(`INSERT OR IGNORE INTO leads (
  id, public_id, from_city, to_city, car_model, car_year, drive_status, ready_date,
  client_name, phone, comment, consent, consent_at, consent_text, consent_text_version,
  consent_doc_version, policy_version, cookie_policy_version, consent_text_sha256, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`);
let added = 0;
db.exec("BEGIN IMMEDIATE");
try {
  for (const l of leads) {
    const r = insert.run(
      l.id, l.publicId, l.from, l.to, l.carModel, l.carYear ?? null, l.driveStatus, l.readyDate ?? null,
      l.name, l.phone, l.comment ?? null, l.consentAt, l.consentText, l.consentTextVersion,
      l.consentDocVersion, l.policyVersion, l.cookiePolicyVersion, l.consentTextSha256, l.createdAt
    );
    added += Number(r.changes);
  }
    const maxId = Number(db.prepare("SELECT coalesce(max(id), 0) AS m FROM leads").get().m);
    const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'leads'").get();
    if (seq) {
      db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'leads' AND seq < ?").run(maxId, maxId);
    } else if (maxId > 0) {
      db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('leads', ?)").run(maxId);
    }
    db.exec("COMMIT");
} catch {
  db.exec("ROLLBACK");
  console.error("pull: local write failed, nothing changed");
  process.exit(4);
}
const have = new Set(db.prepare("SELECT public_id FROM leads").all().map(r => r.public_id));
const missing = leads.filter(l => !have.has(l.publicId)).length;
console.log(JSON.stringify({ remote: leads.length, added, alreadyLocal: leads.length - added, localTotal: have.size, missing }));
db.close();
process.exit(missing === 0 ? 0 : 5);
