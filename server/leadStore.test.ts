import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { leadStoreFromEnv, remoteLeadStore } from "./leadStore.ts";

const lead = {
  from: "Тестоград",
  to: "Примерск",
  carModel: "Учебная модель",
  carYear: "2020",
  driveStatus: "yes",
  readyDate: null,
  name: "Иван Вымышленный",
  phone: "+7 900 000-00-00",
  comment: null,
};
const env = {
  LEADS_API_URL: "https://leads.example.test/tl-leads",
  LEADS_INTAKE_TOKEN: "intake-test",
  LEADS_ADMIN_TOKEN: "admin-test",
};

// Повтор после сбоя идёт с тем же ключом идемпотентности.
const calls: { url: string; init: RequestInit }[] = [];
let n = 0;
const store = remoteLeadStore(env, async (url, init) => {
  calls.push({ url: String(url), init: init ?? {} });
  n += 1;
  if (n === 1) return new Response("{}", { status: 502 });
  return new Response(JSON.stringify({ ok: true, publicId: "T-0007", duplicate: false }), { status: 200 });
});
const saved = await store.submit(lead);
assert.equal(saved.publicId, "T-0007");
assert.equal(calls.length, 2);
const k1 = (calls[0].init.headers as Record<string, string>)["Idempotency-Key"];
const k2 = (calls[1].init.headers as Record<string, string>)["Idempotency-Key"];
assert.ok(k1 && k1 === k2);
assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer intake-test");
const body = JSON.parse(String(calls[0].init.body));
assert.equal(body.consent, true);
assert.match(body.consentTextSha256, /^[0-9a-f]{64}$/);

// В production без адреса хранилища приём выключен, локально заявки не пишутся.
assert.equal(leadStoreFromEnv({ NODE_ENV: "production" }, null), null);

// В серверном коде не должно остаться отправки заявок в Telegram.
const dir = path.dirname(fileURLToPath(import.meta.url));
for (const file of readdirSync(dir)) {
  if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
  const src = readFileSync(path.join(dir, file), "utf8");
  assert.equal(/api\.telegram\.org|TELEGRAM_/i.test(src), false, file);
}
console.log("lead store tests ok");
