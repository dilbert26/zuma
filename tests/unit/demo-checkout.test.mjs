import test from "node:test";
import assert from "node:assert/strict";
import {
  demoCheckoutEnabled,
  DEMO_CUSTOMER,
  demoPolicies,
  DEMO_PAYMENT,
  DEMO_DELIVERY,
} from "../../src/config/demo-checkout.ts";
import { checkoutSchema } from "../../src/schemas/commerce.ts";
import { withCommunications } from "../../src/lib/communications.ts";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
const environment = {
  NODE_ENV: "development",
  ZUMA_ENVIRONMENT: "development",
  ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
  ZUMA_DEV_AUTH_ORIGIN: "http://127.0.0.1:3001",
  ZUMA_DEMO_CHECKOUT: "true",
  ZUMA_MAIL_ENABLED: "true",
};
test("Demo: opt-in local estricto; producción, Vercel, proyecto y orígenes externos se bloquean", () => {
  assert.equal(demoCheckoutEnabled(environment), true);
  assert.equal(demoCheckoutEnabled({}), false);
  for (const patch of [
    { NODE_ENV: "production" },
    { ZUMA_ENVIRONMENT: "production" },
    { VERCEL: "1" },
    { ZUMA_DEV_PROJECT_REF: "otro" },
    { ZUMA_DEV_AUTH_ORIGIN: "https://zumas.vercel.app" },
    { ZUMA_DEV_AUTH_ORIGIN: "http://example.com:3001" },
    { ZUMA_DEV_AUTH_ORIGIN: "http://127.0.0.1:3001/extra" },
    { ZUMA_DEMO_CHECKOUT: "TRUE" },
  ]) {
    assert.throws(() => demoCheckoutEnabled({ ...environment, ...patch }));
  }
});
test("Demo: avisos sin efectos comerciales y datos sintéticos válidos, sin QR ni tarifas", () => {
  assert.deepEqual(checkoutSchema.shape.customer.parse(DEMO_CUSTOMER), DEMO_CUSTOMER);
  assert.equal(DEMO_PAYMENT.qrUrl, null);
  assert.equal(DEMO_DELIVERY.feeCents, "0");
  assert.equal(demoPolicies().length, 5);
  assert(demoPolicies().every((p) => p.content.includes("SIN EFECTOS COMERCIALES")));
});
test("Demo: ni correo ni recuperación cargan un transporte incluso si el correo está habilitado", async () => {
  const old = Object.fromEntries(Object.keys(environment).map((k) => [k, process.env[k]]));
  const cwd = process.cwd(),
    directory = await mkdtemp(path.join(tmpdir(), "zuma-demo-mail-"));
  try {
    process.chdir(directory);
    Object.assign(process.env, environment);
    const runtime = { pool: {}, auth: {}, origin: environment.ZUMA_DEV_AUTH_ORIGIN };
    const active = await withCommunications(
      runtime,
      "synthetic signing fixture ".repeat(3),
      true,
      true,
    );
    assert.equal(active.notifications, null);
    assert.equal(active.recoveryEnabled, false);
    assert.equal(active.mailUnavailable, false);
    assert.equal(active.auth, runtime.auth);
  } finally {
    process.chdir(cwd);
    await rmdir(directory);
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
});
