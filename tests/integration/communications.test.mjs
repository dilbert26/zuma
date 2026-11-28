import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { verifyCommunicationsStructure } from "../../scripts/db/communications-contract.mjs";
import { handleAdministrativeAuth } from "../../src/services/auth/http.ts";
import { requireAdministrator } from "../../src/services/auth/authorization.ts";
import { NotificationRepository } from "../../src/repositories/notifications.ts";
import { OrderNotifications } from "../../src/services/notifications/orders.ts";
import { withClient } from "../../src/repositories/database.ts";
import { stepSnapshots } from "../../scripts/db/apply-commerce.mjs";

test(
  "Comunicaciones reales aisladas: recuperación atómica y cola con transporte simulado",
  { skip: commerceIntegrationSkip, timeout: 300000 },
  async (t) => {
    let f;
    const tokens = [];
    let previousTables,
      previousSnapshot,
      snapshotNamespace,
      snapshotVerified = false;
    const snapshotQuery = (query) => (sql, values) =>
      query(
        sql.replace(/'zuma'/g, "'" + snapshotNamespace + "'"),
        values?.map((v) =>
          typeof v === "string" && v.startsWith("zuma.") ? snapshotNamespace + v.slice(4) : v,
        ),
      );
    try {
      f = await commerceFixture({
        extended: true,
        communications: true,
        singleConnection: true,
        beforeCommunications: async (query) => {
          snapshotNamespace = (
            await query(
              "SELECT n.nspname AS name FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid WHERE c.oid='zuma.shop_orders'::regclass",
            )
          ).rows[0].name;
          assert(/^zuma_acceptance_[a-f0-9]{32}$/.test(snapshotNamespace));
          previousTables = (
            await query(
              "SELECT c.relname AS tablename FROM pg_class c WHERE c.relnamespace=(SELECT relnamespace FROM pg_class WHERE oid='zuma.shop_orders'::regclass) AND c.relkind='r' ORDER BY c.relname",
            )
          ).rows.map((r) => r.tablename);
          assert.equal(previousTables.length, 32);
          previousSnapshot = await stepSnapshots(
            { query: snapshotQuery(query) },
            previousTables,
            false,
            true,
          );
        },
        afterCommunications: async (query) => {
          assert.deepEqual(
            await stepSnapshots({ query: snapshotQuery(query) }, previousTables, false, true),
            previousSnapshot,
          );
          snapshotVerified = true;
        },
        sendResetPassword: async ({ token }) => {
          const open = (
            await f.adminQuery(
              "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name='zuma_commerce_acceptance_runtime' AND state='idle in transaction'",
            )
          ).rows[0].count;
          assert.equal(
            open,
            0,
            "El envío de recuperación no debe mantener una transacción abierta",
          );
          tokens.push(token);
        },
        onPasswordReset: async ({ user }) => {
          assert.equal(
            (
              await withClient(f.pool, (client) =>
                client.query(
                  "SELECT count(*)::int AS count FROM zuma.admin_auth_session WHERE user_id=$1",
                  [user.id],
                ),
              )
            ).rows[0].count,
            0,
          );
        },
      });
      await t.test(
        "El verificador de migración conserva datos, estructura y ACL anteriores",
        async () => {
          assert.equal(snapshotVerified, true);
        },
      );
      const metadata = await verifyCommunicationsStructure(async (sql, values) => {
        const result = await f.adminQuery(
          sql.replace(/'zuma'/g, "'" + f.namespace + "'"),
          values?.map((v) =>
            typeof v === "string" && v.startsWith("zuma.") ? f.namespace + v.slice(4) : v,
          ),
        );
        return {
          ...result,
          rows: result.rows.map((row) => {
            if (row.configuration) {
              assert.deepEqual(
                row.configuration.map((v) => v.replace(/\s/g, "")),
                ["search_path=pg_catalog," + f.namespace],
              );
            }
            return {
              ...row,
              ...(typeof row.definition === "string"
                ? { definition: row.definition.replaceAll(f.namespace + ".", "zuma.") }
                : {}),
              ...(row.configuration
                ? { configuration: row.configuration.map((v) => v.replaceAll(f.namespace, "zuma")) }
                : {}),
            };
          }),
        };
      });
      await t.test("Contrato 7: permisos mínimos, trigger invocador y bitácora inmutable", () => {
        assert.equal(metadata.tables, 20);
        assert.equal(metadata.foreignKeys, 30);
        assert.equal(metadata.authenticationPrivilegesVerified, true);
      });
      const cookie = await f.login(),
        access = f.access(cookie),
        newPassword = randomBytes(36).toString("base64url");
      await t.test(
        "Recuperación: respuesta uniforme, sin registro público ni envío con transacción abierta",
        async () => {
          const requested = await f.requestReset();
          assert.equal(requested.status, 200);
          assert.equal(tokens.length, 1);
          const unknown = await handleAdministrativeAuth(
            f.request("request-password-reset", { email: randomUUID() + "@example.invalid" }),
            "request-password-reset",
            f.dependencies,
          );
          assert.equal(unknown.status, 200);
          assert.deepEqual(await unknown.json(), await requested.json());
          assert.equal(tokens.length, 1);
          assert.equal(
            (
              await handleAdministrativeAuth(
                f.request("sign-up/email", {}),
                "sign-up/email",
                f.dependencies,
              )
            ).status,
            404,
          );
        },
      );
      const reset = (token, newPassword) =>
        handleAdministrativeAuth(
          f.request("reset-password", { token, newPassword }),
          "reset-password",
          f.dependencies,
        );
      await t.test("Contraseña rechazada no consume el enlace ni revoca sesiones", async () => {
        assert.equal((await reset(tokens[0], "corta")).status, 400);
        await requireAdministrator(access);
        assert.equal(
          (
            await f.adminQuery(
              "SELECT count(*)::int AS count FROM zuma.admin_auth_verification WHERE identifier=$1",
              ["reset-password:" + tokens[0]],
            )
          ).rows[0].count,
          1,
        );
      });
      await t.test(
        "Fallo de escritura: rollback real conserva contraseña, enlace y sesiones",
        async () => {
          await f.adminQuery("REVOKE UPDATE(password) ON zuma.admin_auth_account FROM zuma_app");
          try {
            const original = console.error;
            let diagnostics = 0;
            console.error = () => {
              diagnostics++;
            };
            try {
              assert.equal((await reset(tokens[0], newPassword)).status, 503);
            } finally {
              console.error = original;
            }
            assert.equal(diagnostics, 0, "El adaptador no debe imprimir el error original");
          } finally {
            await f.adminQuery("GRANT UPDATE(password) ON zuma.admin_auth_account TO zuma_app");
          }
          await requireAdministrator(access);
          assert.equal(
            (
              await f.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.admin_auth_verification WHERE identifier=$1",
                ["reset-password:" + tokens[0]],
              )
            ).rows[0].count,
            1,
          );
          assert.equal(
            (
              await f.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.admin_security_events WHERE kind='password_changed'",
              )
            ).rows[0].count,
            0,
          );
        },
      );
      await t.test(
        "Consumo concurrente del mismo enlace: una sola confirmación, hash oficial y revocación real",
        async () => {
          const results = await Promise.all([
            reset(tokens[0], newPassword),
            reset(tokens[0], newPassword),
          ]);
          assert.equal(results.filter((r) => r.status === 200).length, 1);
          assert.equal(results.filter((r) => r.status === 400).length, 1);
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session"))
              .rows[0].count,
            0,
          );
          await assert.rejects(requireAdministrator(access));
          assert.equal((await f.signInOriginal()).status, 401);
          const response = await f.signIn(newPassword);
          assert.equal(response.status, 200);
          const headers = new Headers({
            cookie: response.headers
              .getSetCookie()
              .map((c) => c.split(";")[0])
              .join("; "),
          });
          await requireAdministrator(f.access(headers));
          assert.equal((await reset(tokens[0], newPassword)).status, 400);
          await requireAdministrator(f.access(headers));
          assert.equal(
            (
              await f.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.admin_security_events WHERE kind='password_changed'",
              )
            ).rows[0].count,
            1,
          );
        },
      );
      await t.test("Enlace vencido no cambia credenciales ni crea sesiones", async () => {
        assert.equal((await f.requestReset()).status, 200);
        assert.equal(tokens.length, 2);
        await f.adminQuery(
          "UPDATE zuma.admin_auth_verification SET expires_at=now()-interval '1 minute' WHERE identifier=$1",
          ["reset-password:" + tokens[1]],
        );
        assert.equal((await reset(tokens[1], newPassword)).status, 400);
        assert.equal(
          (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session")).rows[0]
            .count,
          1,
        );
      });
      let orderId;
      await t.test("Aviso sintético: guarda la cola sin costos internos ni secretos", async () => {
        const category = (
          await f.adminQuery(
            "INSERT INTO zuma.categories(id,name,slug) VALUES(gen_random_uuid(),'Correo sintético','correo-sintetico') RETURNING id",
          )
        ).rows[0];
        const product = (
          await f.adminQuery(
            "INSERT INTO zuma.products(id,category_id,name,slug) VALUES(gen_random_uuid(),$1,'Producto sintético de correo','producto-correo-sintetico') RETURNING id",
            [category.id],
          )
        ).rows[0];
        const variant = (
          await f.adminQuery(
            "INSERT INTO zuma.product_variants(id,product_id,sku,label,acquisition_cost_cents,regular_price_cents,availability_mode) VALUES(gen_random_uuid(),$1,'MAIL-SYNTHETIC','Presentación sintética',7000,10000,'on_request') RETURNING id",
            [product.id],
          )
        ).rows[0];
        const delivery = (
          await f.adminQuery(
            "INSERT INTO zuma.delivery_methods(id,name,kind,instructions) VALUES(gen_random_uuid(),'Recojo sintético','pickup','Solo prueba') RETURNING id",
          )
        ).rows[0];
        const payment = (
          await f.adminQuery(
            "INSERT INTO zuma.payment_methods(id,name,kind,instructions) VALUES(gen_random_uuid(),'Efectivo sintético','cash','No cobrar') RETURNING id",
          )
        ).rows[0];
        orderId = randomUUID();
        await f.adminQuery(
          "INSERT INTO zuma.shop_orders(id,number,operation_id,request_sha256,receipt_sha256,customer_name,phone,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,policy_versions) VALUES($1,'MAIL-SYNTHETIC',gen_random_uuid(),repeat('a',64),repeat('b',64),'Cliente sintético','59170000003',$2,$3,'{}','{}',10000,0,10000,'[]')",
          [orderId, delivery.id, payment.id],
        );
        await f.adminQuery(
          "INSERT INTO zuma.shop_order_lines(id,order_id,variant_id,product_name,variant_label,sku,availability_mode,quantity,unit_cents,total_cents) VALUES(gen_random_uuid(),$1,$2,'Producto sintético de correo','Presentación sintética','MAIL-SYNTHETIC','on_request',1,10000,10000)",
          [orderId, variant.id],
        );
        await f.adminQuery(
          "INSERT INTO zuma.notification_outbox(id,order_id,state,last_error) VALUES(gen_random_uuid(),$1,'failed','provider_missing')",
          [orderId],
        );
      });
      await t.test(
        "Fallo y reintento concurrente: una sola aceptación, carga idéntica y red fuera de la transacción",
        async () => {
          const repository = new NotificationRepository(f.pool);
          let sends = 0,
            firstMessage;
          const transport = {
            async send(message) {
              sends++;
              if (sends === 1) {
                assert.equal(
                  (
                    await f.adminQuery(
                      "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name='zuma_commerce_acceptance_runtime' AND state='idle in transaction'",
                    )
                  ).rows[0].count,
                  0,
                );
                firstMessage = JSON.stringify(message);
                assert.equal(/acquisition|7000/.test(firstMessage), false);
                throw new Error("Fallo sintético de proveedor");
              }
              assert.ok(
                JSON.stringify(message) === firstMessage,
                "La carga del reintento debe ser idéntica",
              );
              return randomUUID();
            },
          };
          const service = new OrderNotifications(
            repository,
            transport,
            "sender@example.invalid",
            f.dependencies.origin,
          );
          assert.equal(await service.notify(orderId), "failed");
          const responses = await Promise.all([service.notify(orderId), service.notify(orderId)]);
          assert.ok(responses.includes("accepted"));
          assert.equal(sends, 2);
          assert.equal(await service.notify(orderId), "accepted");
          assert.equal(sends, 2);
          const row = (
            await f.adminQuery(
              "SELECT state,attempts,lease_id,lease_until,provider_id IS NOT NULL AS provider FROM zuma.notification_outbox WHERE order_id=$1",
              [orderId],
            )
          ).rows[0];
          assert.equal(row.state, "sent");
          assert.equal(row.attempts, 2);
          assert.equal(row.lease_id, null);
          assert.equal(row.lease_until, null);
          assert.equal(row.provider, true);
          await f.adminQuery(
            "UPDATE zuma.notification_outbox SET state='failed',first_attempt_at=now()-interval '24 hours' WHERE order_id=$1",
            [orderId],
          );
          assert.equal(await service.notify(orderId), "expired");
          assert.equal(sends, 2);
        },
      );
      await f.verifyOriginal();
    } finally {
      tokens.fill(null);
      if (f) {
        await f.close();
        await f.verifyRemoved();
        t.diagnostic(
          "Transporte externo simulado; esquema sintético eliminado, datos originales intactos y conexiones cerradas",
        );
      }
    }
  },
);
