import express from "express";
import type { DatabaseSync } from "node:sqlite";
import { registerAdmin, type AdminAppOptions } from "./adminRoutes.ts";
import { parseLeadBody, type LeadInput } from "./leads.ts";
import { leadStoreFromEnv, type LeadStore } from "./leadStore.ts";

export type AppOptions = AdminAppOptions & {
  env?: NodeJS.ProcessEnv;
  store?: LeadStore | null;
};

export function createApp(options: AppOptions): express.Express {
  const app = express();
  const env = options.env ?? process.env;
  const store =
    options.store !== undefined
      ? options.store
      : leadStoreFromEnv(env, options.db);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));

  app.post("/api/leads", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!store)
      return res
        .status(500)
        .json({ ok: false, error: "Не удалось отправить заявку" });

    const parsed = parseLeadBody(req.body);
    if (!parsed.ok)
      return res.status(parsed.status).json({ ok: false, error: parsed.error });

    try {
      const result = await store.submit(parsed.lead satisfies LeadInput);
      console.info(
        `Lead ${result.duplicate ? "duplicate" : "stored"} ${result.publicId}; store=${store.kind}`
      );
    } catch {
      console.error(`Failed to store lead; store=${store.kind}`);
      return res
        .status(500)
        .json({ ok: false, error: "Не удалось отправить заявку" });
    }
    return res.json({ ok: true });
  });

  registerAdmin(app, {
    db: options.db,
    store,
    env,
    policy: options.policy,
    now: options.now,
  });
  return app;
}
