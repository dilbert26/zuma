import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { withClient, type CatalogPool } from "./database.ts";
export type SecurityEventKind = "login_success" | "login_failure" | "logout" | "revocation";
export class SecurityEvents {
  private readonly pool: CatalogPool;
  private readonly key: string;
  constructor(pool: CatalogPool, key: string) {
    if (key.length < 32) {
      throw new Error("Registro de seguridad no disponible");
    }
    this.pool = pool;
    this.key = key;
  }
  async record(kind: SecurityEventKind, userId?: string, email?: string) {
    const subject = email
      ? createHmac("sha256", this.key).update(z.email().parse(email).toLowerCase()).digest("hex")
      : null;
    await withClient(this.pool, (c) =>
      c.query(
        "INSERT INTO zuma.admin_security_events(id,administrator_id,kind,subject_sha256) VALUES($1,$2,$3,$4)",
        [randomUUID(), userId ?? null, kind, subject],
      ),
    );
  }
  async list() {
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query(
            'SELECT id,kind,created_at AS "createdAt" FROM zuma.admin_security_events ORDER BY created_at DESC,id DESC LIMIT 100',
          )
        ).rows,
    );
  }
}
