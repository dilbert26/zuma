/** Ensayo manual asistido: solo esquema efímero, cuenta sintética y código local. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hashPassword } from "better-auth/crypto";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { catalogApprovalHttpAcceptance } from "./catalog-approval-http.mjs";
import { prepareDemo } from "../../scripts/catalog/demo-checkout.mjs";
import { DEMO_CUSTOMER } from "../../src/config/demo-checkout.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../../src/config/provisional-catalog.ts";
let fixture;
try {
  assert.equal(commerceIntegrationSkip, false);
  fixture = await commerceFixture({ extended: true, communications: true });
  const brand = randomUUID(),
    category = randomUUID(),
    product = randomUUID(),
    variant = randomUUID();
  await fixture.adminQuery(
    "INSERT INTO zuma.brands(id,name,slug) VALUES($1,'Marca sintética','ensayo')",
    [brand],
  );
  await fixture.adminQuery(
    "INSERT INTO zuma.categories(id,name,slug) VALUES($1,'Perfumes de prueba','perfumes-ensayo')",
    [category],
  );
  await fixture.adminQuery(
    "INSERT INTO zuma.products(id,brand_id,category_id,name,slug,status,primary_image_url,primary_image_alt) VALUES($1,$2,$3,'DATOS DE PRUEBA · Perfume sintético','perfume-sintetico','published',$4,'Imagen genérica de prueba')",
    [
      product,
      brand,
      category,
      "https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/" +
        PROVISIONAL_PLACEHOLDER_KEY,
    ],
  );
  await fixture.adminQuery(
    "INSERT INTO zuma.product_variants(id,product_id,sku,label,acquisition_cost_cents,regular_price_cents,availability_mode) VALUES($1,$2,'ZUMA-TEST-BROWSER','50 ml de prueba',5000,10000,'stock')",
    [variant, product],
  );
  await fixture.adminQuery(
    "INSERT INTO zuma.inventory_balances(variant_id,physical) VALUES($1,12)",
    [variant],
  );
  await prepareDemo(fixture.adminQuery);
  // Contraseña de EJEMPLO pública, únicamente en esta identidad efímera y sin datos reales.
  const encoded = await hashPassword("EXAMPLE-local-browser-demo-only");
  await fixture.adminQuery(
    "UPDATE zuma.admin_auth_account SET password=$1 WHERE user_id=$2 AND provider_id='credential'",
    [encoded, fixture.adminId],
  );
  const control = path.resolve("output/catalog-import/local-demo/browser-control.json"),
    stop = path.resolve("output/catalog-import/local-demo/browser-stop");
  await fs.mkdir(path.dirname(control), { recursive: true });
  await assert.rejects(fs.access(stop));
  await catalogApprovalHttpAcceptance(fixture, null, null, {
    interact: async (origin) => {
      await fs.writeFile(
        control,
        JSON.stringify(
          { origin, email: fixture.syntheticLogin().email, customer: DEMO_CUSTOMER },
          null,
          2,
        ) + "\n",
        { mode: 0o600, flag: "wx" },
      );
      console.log(
        JSON.stringify({
          phase: "browser_ready",
          origin,
          control: "output/catalog-import/local-demo/browser-control.json",
        }),
      );
      const deadline = Date.now() + 720000;
      while (Date.now() < deadline) {
        try {
          await fs.access(stop);
          break;
        } catch {
          /* Esperar al ensayo de interfaz. */
        }
        await pause(1000);
      }
      await fs.access(stop);
      const state = (
        await fixture.adminQuery(
          "SELECT (SELECT count(*)::int FROM zuma.shop_orders WHERE number LIKE 'DEMO-%' AND status='confirmed') AS confirmed,(SELECT count(*)::int FROM zuma.notification_outbox) AS notifications,(SELECT count(*)::int FROM zuma.inventory_movements) AS movements,(SELECT sum(reserved)::int FROM zuma.inventory_balances) AS reserved",
        )
      ).rows[0];
      assert.equal(state.confirmed, 1);
      assert.deepEqual(
        { ...state, confirmed: 0 },
        { confirmed: 0, notifications: 0, movements: 0, reserved: 0 },
      );
      await fs.writeFile(
        path.resolve("output/catalog-import/local-demo/browser-result.json"),
        JSON.stringify({ code: 0, ...state, syntheticNamespaceOnly: true }, null, 2) + "\n",
        { mode: 0o600 },
      );
      console.log(JSON.stringify({ code: 0, phase: "browser_verified", ...state }));
    },
  });
  await fixture.verifyOriginal();
  await fixture.close();
  await fixture.verifyRemoved();
  fixture = null;
  console.log(JSON.stringify({ code: 0, originalDataIntact: true, syntheticSchemaRemoved: true }));
} catch {
  console.log(JSON.stringify({ code: 2, reason: "demo_browser_stopped" }));
  process.exitCode = 2;
} finally {
  await fixture?.close();
}
