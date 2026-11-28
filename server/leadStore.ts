import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PDN } from "../shared/pdn.ts";
import {
  consentTextSha256,
  deleteLead,
  listLeads,
  saveLead,
  type LeadInput,
  type StoredLead,
} from "./leads.ts";

/**
 * Где хранятся заявки. В production — только удалённое хранилище на сервере
 * в Яндекс Облаке (закрытая схема Supabase). Локальная SQLite — для тестов и
 * разработки. Сайт на Jasmin заявки у себя не хранит.
 */
export interface LeadStore {
  readonly kind: "remote" | "local";
  submit(lead: LeadInput): Promise<{ publicId: string; duplicate: boolean }>;
  list(limit?: number): Promise<StoredLead[]>;
  remove(publicId: string): Promise<boolean>;
}

export class LeadStoreError extends Error {}

export function localLeadStore(db: DatabaseSync): LeadStore {
  return {
    kind: "local",
    async submit(lead) {
      return { publicId: saveLead(db, lead), duplicate: false };
    },
    async list(limit = 500) {
      return listLeads(db, limit);
    },
    async remove(publicId) {
      return deleteLead(db, publicId);
    },
  };
}

type FetchImpl = typeof fetch;

export function remoteLeadStore(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl = fetch
): LeadStore {
  const base = (env.LEADS_API_URL ?? "").trim().replace(/\/+$/, "");
  const intakeToken = (env.LEADS_INTAKE_TOKEN ?? "").trim();
  const adminToken = (env.LEADS_ADMIN_TOKEN ?? "").trim();
  if (!/^https:\/\//.test(base) || !intakeToken || !adminToken) {
    throw new LeadStoreError("remote lead store is not configured");
  }

  async function call(
    method: string,
    path: string,
    token: string,
    body?: unknown,
    extra: Record<string, string> = {},
    timeoutMs = 8000
  ): Promise<Response> {
    return fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  return {
    kind: "remote",
    async submit(lead) {
      const payload = {
        ...lead,
        consent: true,
        consentText: PDN.consentCheckboxText,
        consentTextVersion: PDN.consentCheckboxVersion,
        consentDocVersion: PDN.consentDocVersion,
        policyVersion: PDN.policyVersion,
        cookiePolicyVersion: PDN.cookiePolicyVersion,
        consentTextSha256: consentTextSha256(),
      };
      // Один ключ на попытку посетителя: повтор после обрыва связи не создаст дубль.
      const key = randomUUID();
      let lastError = "unknown";
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await call("POST", "/v1/leads", intakeToken, payload, {
            "Idempotency-Key": key,
          });
          if (res.ok) {
            const data = (await res.json()) as {
              publicId?: string;
              duplicate?: boolean;
            };
            if (!data.publicId) throw new LeadStoreError("bad response");
            return { publicId: data.publicId, duplicate: Boolean(data.duplicate) };
          }
          lastError = `http ${res.status}`;
          if (res.status < 500) break;
        } catch (err) {
          lastError = err instanceof LeadStoreError ? err.message : "network";
        }
        await new Promise(r => setTimeout(r, 400 * attempt));
      }
      throw new LeadStoreError(`remote submit failed: ${lastError}`);
    },
    async list(limit = 500) {
      const res = await call("GET", `/v1/admin/leads?limit=${limit}`, adminToken);
      if (!res.ok) throw new LeadStoreError(`remote list failed: http ${res.status}`);
      const data = (await res.json()) as { leads?: StoredLead[] };
      return Array.isArray(data.leads) ? data.leads : [];
    },
    async remove(publicId) {
      if (!/^T-\d+$/.test(publicId)) return false;
      const res = await call(
        "DELETE",
        `/v1/admin/leads/${encodeURIComponent(publicId)}`,
        adminToken
      );
      if (res.status === 404) return false;
      if (!res.ok) throw new LeadStoreError(`remote delete failed: http ${res.status}`);
      return true;
    },
  };
}

/** В production без настроек удалённого хранилища приём выключен: локально ПДн не пишем. */
export function leadStoreFromEnv(
  env: NodeJS.ProcessEnv,
  db: DatabaseSync | null
): LeadStore | null {
  if ((env.LEADS_API_URL ?? "").trim()) {
    try {
      return remoteLeadStore(env);
    } catch {
      console.error("Remote lead store is misconfigured");
      return null;
    }
  }
  if (env.NODE_ENV === "production") {
    console.error("LEADS_API_URL is missing; lead intake is disabled");
    return null;
  }
  return db ? localLeadStore(db) : null;
}
