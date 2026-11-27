import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { TLSSocket } from "node:tls";
import sharp from "sharp";
import { NextRequest } from "next/server.js";
import {
  ProductCreationRepository,
  creationFingerprint,
} from "../../src/repositories/product-creation.ts";
import { ProductCreation } from "../../src/services/administration/product-creation.ts";
import { CreationError } from "../../src/services/administration/creation-error.ts";
import { handleProductCreation } from "../../src/services/administration/creation-http.ts";
import { assertNoPendingCreation } from "../../src/repositories/administration.ts";
import { creationRequestSchema } from "../../src/schemas/product-creation.ts";
import { photoRecordSchema, photoUrl } from "../../src/schemas/product-photos.ts";
import {
  prepareCreationPhoto,
  creationManifest,
  submitProductCreation,
} from "../../src/lib/product-creation-client.ts";
import {
  DEVELOPMENT_CREATION_SCHEMA_MARKER,
  DEVELOPMENT_SCHEMA_MARKER,
  DEVELOPMENT_PHOTO_SCHEMA_MARKER,
} from "../../src/config/development-schema.ts";
import { getDevelopmentAdmin } from "../../src/lib/development-admin.ts";

const origin = "http://127.0.0.1:3001";
const category = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Categoría sintética",
  slug: "categoria-sintetica",
  isActive: true,
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function access(id = "synthetic-admin") {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () =>
      id
        ? {
            user: { id },
            session: {
              id: "synthetic-session",
              userId: id,
              createdAt: new Date(+now - 1000),
              expiresAt: new Date(+now + 60000),
            },
          }
        : null,
    readBinding: async () => ({ userId: id, enabled: true }),
  };
}
const actor = {
  administratorId: "synthetic-admin",
  sessionId: "synthetic-session",
  authenticatedAt: new Date(),
};
async function requestWithPhotos(count = 1, status = "published") {
  const files = [];
  for (let i = 0; i < count; i++) {
    files.push(
      await sharp({ create: { width: 12 + i, height: 10, channels: 3, background: "#eeddee" } })
        .png()
        .toBuffer(),
    );
  }
  const request = creationRequestSchema.parse({
    operationId: randomUUID(),
    product: {
      name: "Producto sintético",
      slug: "producto-sintetico",
      categoryId: category.id,
      status,
    },
    variants: [
      {
        sku: "SYN-01",
        label: "Presentación sintética",
        acquisitionCostCents: "1234",
        regularPriceCents: "2500",
        availabilityMode: "on_request",
      },
    ],
    photos: files.map((bytes, i) => ({
      id: randomUUID(),
      sha256: digest(bytes),
      bytes: bytes.length,
      mime: "image/png",
      alt: `Imagen sintética ${i + 1}`,
    })),
  });
  return { request, files };
}

// Adaptador de pg exclusivamente en memoria. Ejecuta las sentencias del repositorio
// real y simula snapshots/rollback, no el motor ni los bloqueos de PostgreSQL.
function fixture() {
  let state = { products: [], variants: [], photos: [], operations: [], audits: 0 };
  let snapshot,
    inTransaction = false,
    connected = 0,
    tail = Promise.resolve();
  const calls = [],
    events = [],
    objects = new Map();
  const flags = {
    authorized: true,
    busy: false,
    publicationValid: true,
    auditFails: false,
    uploadFails: false,
    uploadUncertain: false,
    commitUncertain: false,
    clock: 0,
  };
  const result = (rows = [], rowCount = rows.length) => ({ rows: structuredClone(rows), rowCount });
  const assignProduct = (v) => ({
    id: v[0],
    brandId: v[1],
    categoryId: v[2],
    name: v[3],
    slug: v[4],
    description: v[5],
    status: v[6],
    isFeatured: v[7],
    primaryImage: v[8] === null ? null : { url: v[8], alt: v[9] },
  });
  const client = {
    async query(sql, v = []) {
      calls.push({ sql, values: v });
      if (sql === "BEGIN") {
        inTransaction = true;
        snapshot = structuredClone(state);
        return { command: "BEGIN", rows: [] };
      }
      if (sql === "ROLLBACK") {
        inTransaction = false;
        state = snapshot;
        events.push("rollback");
        return { command: "ROLLBACK", rows: [] };
      }
      if (sql === "COMMIT") {
        inTransaction = false;
        events.push("commit");
        if (flags.commitUncertain) {
          throw new Error("Resultado sintético incierto");
        }
        return { command: "COMMIT", rows: [] };
      }
      if (sql.startsWith("SET LOCAL")) {
        return result();
      }
      if (sql.includes("FOR SHARE OF s")) {
        return result(flags.authorized ? [{ allowed: true }] : []);
      }
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return result([{ acquired: !flags.busy }]);
      }
      if (sql.startsWith("SELECT id,administrator_id AS")) {
        return result(state.operations.filter((o) => o.id === v[0]));
      }
      if (sql.startsWith("SELECT id,administrator_id FROM")) {
        return result(
          state.operations
            .filter((o) => o.productId === v[0] && o.state === "pending")
            .map((o) => ({ id: o.id, administrator_id: o.administratorId })),
        );
      }
      if (sql.startsWith("SELECT id FROM zuma.product_creation_operations")) {
        return result(
          state.operations
            .filter((o) => o.productId === v[0] && o.state === "pending")
            .map(({ id }) => ({ id })),
        );
      }
      if (sql.startsWith("INSERT INTO zuma.product_creation_operations")) {
        state.operations.push({
          id: v[0],
          administratorId: v[1],
          productId: v[2],
          requestSha256: v[3],
          desiredStatus: v[4],
          photos: JSON.parse(v[5]),
          state: "pending",
          transferToken: null,
          transferExpires: null,
        });
        events.push("operation");
        return result([], 1);
      }
      if (sql.startsWith("UPDATE zuma.product_creation_operations SET transfer_token=$2")) {
        const o = state.operations.find(
          (o) =>
            o.id === v[0] &&
            o.state === "pending" &&
            (o.transferToken === null || o.transferExpires <= flags.clock),
        );
        if (o) {
          o.transferToken = v[1];
          o.transferExpires = flags.clock + 120000;
        }
        return result([], o ? 1 : 0);
      }
      if (sql.startsWith("SELECT (transfer_token=$2")) {
        const o = state.operations.find((o) => o.id === v[0]);
        return result([
          {
            valid:
              !!o &&
              o.transferToken === v[1] &&
              o.transferExpires > flags.clock &&
              o.state === "pending",
          },
        ]);
      }
      if (sql.startsWith("UPDATE zuma.product_creation_operations SET transfer_token=NULL")) {
        const o = state.operations.find(
          (o) =>
            o.id === v[0] &&
            o.transferToken === v[1] &&
            o.transferExpires > flags.clock &&
            o.state === "pending",
        );
        if (o) {
          o.transferToken = null;
          o.transferExpires = null;
        }
        return result([], o ? 1 : 0);
      }
      if (sql.startsWith("UPDATE zuma.product_creation_operations")) {
        const o = state.operations.find(
          (o) => o.id === v[0] && o.administratorId === v[1] && o.state === "pending",
        );
        if (o) {
          o.state = "completed";
        }
        return result([], o ? 1 : 0);
      }
      if (sql.startsWith("INSERT INTO zuma.products")) {
        const p = assignProduct(v);
        state.products.push(p);
        return result([p]);
      }
      if (sql.startsWith("UPDATE zuma.products")) {
        const p = assignProduct(v);
        state.products[state.products.findIndex((p) => p.id === v[0])] = p;
        return result([p]);
      }
      if (sql.startsWith("SELECT id, brand_id") || sql.startsWith("SELECT id FROM zuma.products")) {
        return result(state.products.filter((p) => p.id === v[0]));
      }
      if (sql.startsWith("INSERT INTO zuma.product_variants")) {
        const variant = {
          id: v[0],
          productId: v[1],
          sku: v[2],
          label: v[3],
          acquisitionCostCents: v[4],
          regularPriceCents: v[5],
          availabilityMode: v[6],
          isActive: v[7],
        };
        state.variants.push(variant);
        return result([variant]);
      }
      if (sql.startsWith("SELECT count(*)::integer AS count")) {
        return result([{ count: state.variants.filter((p) => p.productId === v[0]).length }]);
      }
      if (sql.startsWith("SELECT p.id,p.brand_id")) {
        const p = state.products.find((p) => p.id === v[0]);
        return result(
          p
            ? [
                {
                  ...p,
                  brand: null,
                  category,
                  variants: state.variants.filter((r) => r.productId === p.id),
                },
              ]
            : [],
        );
      }
      if (sql.startsWith("SELECT EXISTS")) {
        return result([{ valid: flags.publicationValid }]);
      }
      if (sql.startsWith("SELECT id,product_id")) {
        return result(
          state.photos.filter((r) => r.productId === v[0]).sort((a, b) => a.id.localeCompare(b.id)),
        );
      }
      if (sql.startsWith("INSERT INTO zuma.product_photos")) {
        state.photos.push(
          photoRecordSchema.parse({
            id: v[0],
            productId: v[1],
            objectKey: v[3],
            sha256: v[4],
            bytes: v[5],
            width: v[6],
            height: v[7],
            alt: v[8],
            state: "pending",
            position: null,
          }),
        );
        events.push("reserve");
        return result([], 1);
      }
      if (sql.startsWith("UPDATE zuma.product_photos")) {
        const p = state.photos.find((p) => p.productId === v[0] && p.id === v[1]);
        assert.ok(p);
        p.state = "attached";
        p.position = v[2];
        return result([], 1);
      }
      if (sql.startsWith("INSERT INTO zuma.admin_audit_events")) {
        if (flags.auditFails) {
          throw new Error("Auditoría sintética fallida");
        }
        state.audits++;
        return result([], 1);
      }
      throw new Error("Sentencia no implementada en el adaptador de pruebas");
    },
  };
  // Cada conexión obtiene su liberación propia; el adaptador serializa transacciones.
  const pool = {
    connect: async () => {
      const previous = tail;
      let unlock;
      tail = new Promise((resolve) => {
        unlock = resolve;
      });
      await previous;
      connected++;
      return {
        query: client.query,
        release: () => {
          connected--;
          unlock();
        },
      };
    },
  };
  const storage = {
    async verifyIfPresent(key, hash, bytes) {
      assert.equal(connected, 0, "Storage no puede retener un cliente de PostgreSQL");
      assert.equal(
        inTransaction,
        false,
        "Storage no puede ejecutarse con una transacción SQL abierta",
      );
      events.push("probe");
      const data = objects.get(key);
      if (!data) {
        return false;
      }
      if (digest(data) !== hash || data.length !== bytes) {
        throw new Error("Objeto sintético incompatible");
      }
      return true;
    },
    async verify(key, hash, bytes) {
      if (!(await this.verifyIfPresent(key, hash, bytes))) {
        throw new Error("Objeto sintético ausente");
      }
    },
    async upload(key, bytes) {
      assert.equal(connected, 0, "Storage no puede retener un cliente de PostgreSQL");
      assert.equal(inTransaction, false, "Storage no puede retener transacciones ni bloqueos SQL");
      await flags.beforeUpload?.();
      assert.ok(state.photos.some((p) => p.objectKey === key));
      assert.ok(events.lastIndexOf("commit") > events.lastIndexOf("reserve"));
      events.push("upload");
      if (flags.uploadFails) {
        throw new Error("Subida sintética fallida");
      }
      assert.ok(!objects.has(key));
      objects.set(key, Buffer.from(bytes));
      if (flags.uploadUncertain) {
        throw new Error("Respuesta sintética perdida");
      }
    },
    async remove() {
      assert.fail("La creación nunca elimina objetos");
    },
  };
  const repo = new ProductCreationRepository(pool);
  return {
    repo,
    service: new ProductCreation(repo, async () => storage),
    pool,
    client,
    storage,
    calls,
    events,
    flags,
    objects,
    state: () => state,
  };
}
async function uploadAll(f, request, files) {
  for (const [index, photo] of request.photos.entries()) {
    await f.service.upload(access(), request.operationId, photo.id, files[index], photo.mime);
  }
}

for (const count of [1, 3, 8]) {
  test(`Creación: publicar con ${count} fotografías, orden y principal`, async () => {
    const f = fixture(),
      { request, files } = await requestWithPhotos(count);
    const started = await f.service.start(access(), request);
    assert.equal(started.state, "pending");
    assert.equal(f.state().products[0].status, "draft");
    await uploadAll(f, request, files);
    assert.equal(f.state().products[0].primaryImage, null);
    const saved = await f.service.finish(access(), request.operationId);
    assert.equal(saved.state, "completed");
    assert.equal(saved.productId, started.productId);
    assert.equal(f.state().products[0].status, "published");
    assert.equal(
      f.state().products[0].primaryImage.url,
      photoUrl(`products/${saved.productId}/${request.photos[0].id}.webp`),
    );
    for (const [i, p] of request.photos.entries()) {
      assert.equal(f.state().photos.find((r) => r.id === p.id).position, i);
    }
    assert.equal(f.objects.size, count);
  });
}
test("Creación: borrador sin fotografías ni configuración Storage", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos(0, "draft");
  const service = new ProductCreation(f.repo, async () => assert.fail("No debe requerir Storage"));
  await service.start(access(), request);
  assert.equal((await service.finish(access(), request.operationId)).state, "completed");
  assert.equal(f.state().products[0].primaryImage, null);
});
test("Creación: fotos como borrador no publican el producto", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos(1, "draft");
  await f.service.start(access(), request);
  await uploadAll(f, request, files);
  await f.service.finish(access(), request.operationId);
  assert.equal(f.state().products[0].status, "draft");
  assert.ok(f.state().products[0].primaryImage);
});
test("Validación: publicar exige fotografía y variante activa; máximo ocho", async () => {
  const { request } = await requestWithPhotos();
  for (const input of [
    { ...request, photos: [] },
    { ...request, variants: request.variants.map((v) => ({ ...v, isActive: false })) },
    {
      ...request,
      photos: Array.from({ length: 9 }, () => ({ ...request.photos[0], id: randomUUID() })),
    },
    { ...request, photos: [request.photos[0], request.photos[0]] },
  ]) {
    assert.equal(creationRequestSchema.safeParse(input).success, false);
  }
});
test("Validación: rechaza metadatos arbitrarios, URL manual y archivos no admitidos", async () => {
  const { request } = await requestWithPhotos();
  for (const photo of [
    { ...request.photos[0], mime: "image/svg+xml" },
    { ...request.photos[0], bytes: 5_000_001 },
    { ...request.photos[0], token: "dato-sintetico" },
  ]) {
    assert.equal(creationRequestSchema.safeParse({ ...request, photos: [photo] }).success, false);
  }
  assert.equal(
    creationRequestSchema.safeParse({
      ...request,
      product: { ...request.product, primaryImage: null },
    }).success,
    false,
  );
});
test("Reintento y doble petición simultánea: un producto, variantes y operación", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  const results = await Promise.all([
    f.service.start(access(), request),
    f.service.start(access(), request),
  ]);
  assert.equal(results[0].productId, results[1].productId);
  assert.equal(f.state().products.length, 1);
  assert.equal(f.state().variants.length, 1);
  assert.equal(f.state().operations.length, 1);
});
test("Concurrencia: bloqueo ocupado no escribe ni llama Storage", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  f.flags.busy = true;
  await assert.rejects(f.service.start(access(), request), { code: "busy" });
  assert.equal(f.state().products.length, 0);
  assert.equal(f.objects.size, 0);
});

test("Red lenta: no retiene conexión SQL, impide otra transferencia y no publica", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  let entered, resume;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise((resolve) => {
    resume = resolve;
  });
  f.flags.beforeUpload = async () => {
    entered();
    await waiting;
  };
  const transfer = uploadAll(f, request, files);
  await ready;
  try {
    await assert.rejects(uploadAll(f, request, files), { code: "busy" });
    await assert.rejects(f.service.finish(access(), request.operationId), { code: "busy" });
    assert.equal(f.state().products[0].status, "draft");
  } finally {
    resume();
  }
  await transfer;
  assert.equal((await f.service.finish(access(), request.operationId)).state, "completed");
  assert.equal(f.events.filter((event) => event === "upload").length, 1);
});

test("Reserva vencida: trabajador anterior no puede liberar ni reutilizar el token", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos(0, "draft");
  await f.service.start(access(), request);
  const first = await f.repo.run(request.operationId, actor, (ctx) => ctx.claimTransfer());
  f.flags.clock += 120001;
  await assert.rejects(f.service.finish(access(), request.operationId), { code: "busy" });
  const second = await f.repo.run(request.operationId, actor, (ctx) => ctx.claimTransfer());
  assert.notEqual(first, second);
  await assert.rejects(
    f.repo.run(request.operationId, actor, (ctx) => ctx.assertTransfer(first)),
    { code: "busy" },
  );
  await assert.rejects(
    f.repo.run(request.operationId, actor, (ctx) => ctx.releaseTransfer(first)),
    { code: "busy" },
  );
  assert.equal(f.state().operations[0].transferToken, second);
  await f.repo.run(request.operationId, actor, (ctx) => ctx.releaseTransfer(second));
  assert.equal((await f.service.finish(access(), request.operationId)).state, "completed");
});

test("Interrupción tras subir: verifica el mismo objeto al recuperar, sin duplicar POST", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  f.flags.beforeUpload = async () => {
    f.flags.clock += 120001;
  };
  await assert.rejects(uploadAll(f, request, files), { code: "busy" });
  assert.equal(f.objects.size, 1);
  assert.equal(f.state().operations[0].state, "pending");
  assert.equal(f.state().products[0].primaryImage, null);
  f.flags.beforeUpload = undefined;
  await uploadAll(f, request, files);
  await f.service.finish(access(), request.operationId);
  assert.equal(f.events.filter((event) => event === "upload").length, 1);
});

for (const [marker, photos, creation] of [
  [DEVELOPMENT_SCHEMA_MARKER, false, false],
  [DEVELOPMENT_PHOTO_SCHEMA_MARKER, true, false],
  [DEVELOPMENT_CREATION_SCHEMA_MARKER, true, true],
]) {
  test(`Compatibilidad runtime: contrato ${JSON.parse(marker).contractVersion}`, async () => {
    const previous = {
      runtime: globalThis.zumaDevelopmentRuntime,
      node: process.env.NODE_ENV,
      enabled: process.env.ZUMA_ADMIN_ENABLED,
      vercel: process.env.VERCEL,
    };
    const socket = new TLSSocket();
    socket.authorized = true;
    socket.getProtocol = () => "TLSv1.3";
    const calls = [];
    const client = {
      connection: { stream: socket },
      query: async (sql) => {
        calls.push(sql);
        return {
          rows: [
            {
              database: "postgres",
              role: "zuma_app",
              schema: "zuma",
              superuser: false,
              createDatabase: false,
              createRole: false,
              bypassRls: false,
              marker,
              owner: "postgres",
              ssl: true,
              version: "TLSv1.3",
            },
          ],
        };
      },
      release() {},
    };
    try {
      process.env.NODE_ENV = "development";
      process.env.ZUMA_ADMIN_ENABLED = "true";
      delete process.env.VERCEL;
      globalThis.zumaDevelopmentRuntime = Promise.resolve({
        pool: { connect: async () => client },
        auth: {},
        origin,
      });
      const runtime = await getDevelopmentAdmin();
      assert.equal(runtime.photosEnabled, photos);
      assert.equal(runtime.creationEnabled, creation);
      assert.equal(calls.length, 1);
      assert.ok(!calls[0].includes("product_creation_operations"));
    } finally {
      socket.destroy();
      globalThis.zumaDevelopmentRuntime = previous.runtime;
      for (const [key, value] of [
        ["NODE_ENV", previous.node],
        ["ZUMA_ADMIN_ENABLED", previous.enabled],
        ["VERCEL", previous.vercel],
      ]) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
}
test("Reintento con datos distintos no reutiliza la operación", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  await f.service.start(access(), request);
  await assert.rejects(
    f.service.start(access(), {
      ...request,
      product: { ...request.product, name: "Otro producto" },
    }),
    { code: "conflict" },
  );
  assert.equal(f.state().products[0].name, request.product.name);
});
test("Aislamiento: otro administrador no lee, sube ni finaliza", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  for (const work of [
    () => f.service.start(access("other-admin"), request),
    () => f.service.status(access("other-admin"), request.operationId),
    () =>
      f.service.upload(
        access("other-admin"),
        request.operationId,
        request.photos[0].id,
        files[0],
        "image/png",
      ),
    () => f.service.finish(access("other-admin"), request.operationId),
  ]) {
    await assert.rejects(work(), { code: "forbidden" });
  }
  assert.equal(f.objects.size, 0);
});
test("Autorización: sin sesión o con sesión revocada no hay escrituras", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  await assert.rejects(f.service.start(access(null), request), { code: "authentication_required" });
  assert.equal(f.calls.length, 0);
  f.flags.authorized = false;
  await assert.rejects(f.service.start(access(), request), { code: "constraint_violation" });
  assert.equal(f.state().products.length, 0);
});
test("Autorización: sesión no reciente puede leer, pero no crear ni escribir", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  await f.service.start(access(), request);
  const old = access();
  const read = old.readSession;
  old.readSession = async () => {
    const data = await read();
    data.session.createdAt = new Date(+old.now() - 301000);
    return data;
  };
  assert.equal((await f.service.status(old, request.operationId)).status.state, "pending");
  await assert.rejects(f.service.finish(old, request.operationId), {
    code: "reauthentication_required",
  });
});
test("Archivo distinto, MIME manipulado o fotografía ajena: rechazo antes de reservar", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  for (const args of [
    [randomUUID(), files[0], "image/png"],
    [request.photos[0].id, files[0], "image/jpeg"],
    [request.photos[0].id, Buffer.from("archivo sintético"), "image/png"],
  ]) {
    await assert.rejects(f.service.upload(access(), request.operationId, ...args), {
      code: "conflict",
    });
  }
  assert.equal(f.state().photos.length, 0);
  assert.equal(f.objects.size, 0);
});
test("Archivo con extensión/MIME admitido pero contenido no imagen: rechazo", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  const bytes = Buffer.from("contenido sintético no decodificable");
  request.photos[0] = { ...request.photos[0], bytes: bytes.length, sha256: digest(bytes) };
  await f.service.start(access(), request);
  await assert.rejects(
    f.service.upload(access(), request.operationId, request.photos[0].id, bytes, "image/png"),
    { code: "invalid_image" },
  );
  assert.equal(f.state().photos.length, 0);
});
test("Error parcial: reserva durable antes de subir y recuperación sin duplicados", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos(2);
  await f.service.start(access(), request);
  await f.service.upload(
    access(),
    request.operationId,
    request.photos[0].id,
    files[0],
    "image/png",
  );
  f.flags.uploadFails = true;
  await assert.rejects(
    f.service.upload(access(), request.operationId, request.photos[1].id, files[1], "image/png"),
  );
  await assert.rejects(f.service.finish(access(), request.operationId));
  assert.equal(f.state().products[0].status, "draft");
  assert.equal(f.state().operations[0].state, "pending");
  assert.equal(f.state().photos.length, 2);
  f.flags.uploadFails = false;
  f.flags.clock += 120001; // Recuperación de la reserva incierta después de vencer.
  await uploadAll(f, request, files);
  await f.service.finish(access(), request.operationId);
  assert.equal(f.objects.size, 2);
  assert.equal(f.state().products.length, 1);
  assert.equal(f.events.filter((e) => e === "upload").length, 3);
});
test("Respuesta de subida perdida: verifica el objeto exacto sin repetir POST", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  f.flags.uploadUncertain = true;
  await uploadAll(f, request, files);
  await uploadAll(f, request, files);
  assert.equal(f.events.filter((e) => e === "upload").length, 1);
  assert.equal((await f.service.finish(access(), request.operationId)).state, "completed");
});
test("Objeto previo con hash diferente: no sobrescribir ni publicar", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  const started = await f.service.start(access(), request);
  f.objects.set(
    `products/${started.productId}/${request.photos[0].id}.webp`,
    Buffer.from("otro contenido sintético"),
  );
  await assert.rejects(uploadAll(f, request, files));
  assert.equal(f.events.includes("upload"), false);
  assert.equal(f.state().products[0].status, "draft");
});
test("Finalizar con archivo pendiente ausente no publica", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  await f.service.start(access(), request);
  await assert.rejects(f.service.finish(access(), request.operationId), { code: "incomplete" });
  assert.equal(f.state().products[0].primaryImage, null);
});
test("Rollback: fallo de auditoría al iniciar no deja producto ni operación", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  f.flags.auditFails = true;
  await assert.rejects(f.service.start(access(), request));
  assert.equal(f.state().products.length, 0);
  assert.equal(f.state().variants.length, 0);
  assert.equal(f.state().operations.length, 0);
});
test("Rollback final y recuperación: ni asociación parcial ni publicación parcial", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos(2);
  await f.service.start(access(), request);
  await uploadAll(f, request, files);
  f.flags.auditFails = true;
  await assert.rejects(f.service.finish(access(), request.operationId));
  assert.ok(f.state().photos.every((p) => p.state === "pending" && p.position === null));
  assert.equal(f.state().products[0].primaryImage, null);
  f.flags.auditFails = false;
  await f.service.finish(access(), request.operationId);
  assert.ok(f.state().photos.every((p) => p.state === "attached"));
});
test("Reglas de publicación revalidadas al finalizar", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  await uploadAll(f, request, files);
  f.flags.publicationValid = false;
  await assert.rejects(f.service.finish(access(), request.operationId), {
    code: "publication_invalid",
  });
  assert.equal(f.state().products[0].status, "draft");
  assert.equal(f.state().photos[0].state, "pending");
});
test("Datos del borrador cambiados externamente impiden finalizar con la huella antigua", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos(0, "draft");
  await f.service.start(access(), request);
  f.state().variants[0].regularPriceCents = "2600";
  await assert.rejects(f.service.finish(access(), request.operationId), { code: "conflict" });
});
test("Operación completada: reintentos no revierten ediciones posteriores", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos();
  await f.service.start(access(), request);
  await uploadAll(f, request, files);
  const done = await f.service.finish(access(), request.operationId);
  f.state().products[0].name = "Edición posterior";
  assert.deepEqual(await f.service.start(access(), request), done);
  assert.deepEqual(await f.service.finish(access(), request.operationId), done);
  assert.equal(f.state().products[0].name, "Edición posterior");
  assert.equal((await f.service.status(access(), request.operationId)).request, null);
});
test("Recuperación tras reiniciar servicio: reconstruye datos y huella desde filas durables", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos(2);
  await f.service.start(access(), request);
  await uploadAll(f, request, files);
  const restarted = new ProductCreation(
    new ProductCreationRepository(f.pool),
    async () => f.storage,
  );
  const resume = await restarted.status(access(), request.operationId);
  assert.equal(creationFingerprint(resume.request), creationFingerprint(request));
  assert.equal((await restarted.finish(access(), request.operationId)).state, "completed");
});
test("Edición normal bloqueada mientras la operación está pendiente", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos(0, "draft");
  const started = await f.service.start(access(), request);
  await assert.rejects(assertNoPendingCreation(f.client, started.productId), {
    code: "creation_pending",
  });
  assert.equal(
    await f.repo.pendingForProduct(started.productId, actor.administratorId),
    request.operationId,
  );
  await f.service.finish(access(), request.operationId);
  await assertNoPendingCreation(f.client, started.productId);
});
test("COMMIT incierto: se comunica fallo y no se reintenta automáticamente", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos();
  f.flags.commitUncertain = true;
  await assert.rejects(f.service.start(access(), request));
  assert.equal(f.events.filter((e) => e === "commit").length, 1);
});
test("SQL: entradas por parámetros, mutex transaccional, autorización y rol sin borrado", async () => {
  const f = fixture(),
    { request } = await requestWithPhotos(0, "draft");
  await f.service.start(access(), request);
  await f.service.finish(access(), request.operationId);
  assert.ok(
    f.calls.some(
      (c) => c.sql.includes("pg_try_advisory_xact_lock") && c.values[0] === request.operationId,
    ),
  );
  assert.ok(f.calls.some((c) => c.sql.includes("FOR SHARE OF s")));
  assert.ok(
    f.calls.every(
      (c) => !c.sql.includes(request.operationId) && !c.sql.includes(request.product.name),
    ),
  );
  assert.ok(f.calls.every((c) => !/DELETE|TRUNCATE|ALTER/.test(c.sql)));
});

function http(dependencies, suffix = "", options = {}) {
  return handleProductCreation(
    new NextRequest(origin + "/api/admin/product-creations" + suffix, {
      method: "POST",
      headers: {
        Origin: origin,
        Host: "127.0.0.1:3001",
        "Content-Type": "application/json",
        ...options.headers,
      },
      body: "{}",
      ...options,
    }),
    dependencies,
  );
}
function httpFixture(authorized = true) {
  const calls = [];
  return {
    calls,
    enabled: true,
    origin,
    access: access(authorized ? "synthetic-admin" : null),
    service() {
      calls.push("service");
      return {
        start: async (_access, value) => {
          calls.push(value);
          return { operationId: randomUUID(), productId: randomUUID(), state: "pending" };
        },
      };
    },
  };
}
test("HTTP con NextRequest real: origen 127.0.0.1 autorizado pese a normalización interna", async () => {
  const f = httpFixture();
  const response = await http(f);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store, private");
});
for (const badOrigin of [
  "http://localhost:3001",
  "http://127.0.0.1:3002",
  "https://127.0.0.1:3001",
  "https://external.example.invalid",
  "null",
]) {
  test(`HTTP: origen no autorizado (${badOrigin}) sin acceso al servicio`, async () => {
    const f = httpFixture();
    const response = await http(f, "", {
      headers: { Origin: badOrigin, Host: "127.0.0.1:3001", "Content-Type": "application/json" },
    });
    assert.equal(response.status, 403);
    assert.equal(f.calls.length, 0);
  });
}
test("HTTP: contrato antiguo y sesión ausente no leen cuerpos ni inicializan servicio", async () => {
  for (const f of [{ ...httpFixture(), enabled: false }, httpFixture(false)]) {
    const response = await http(f);
    assert.ok([401, 503].includes(response.status));
    assert.equal(f.calls.length, 0);
  }
});
test("HTTP: JSON inválido y cuerpo excesivo fallan sin contenido original", async () => {
  for (const [body, status] of [
    ["{dato-sintetico", 400],
    ["x".repeat(512001), 413],
  ]) {
    const f = httpFixture(),
      response = await http(f, "", { body });
    assert.equal(response.status, status);
    assert.equal(f.calls.length, 1);
    assert.ok(!(await response.text()).includes(body));
  }
});
test("HTTP: errores controlados no exponen excepciones internas", async () => {
  const f = httpFixture();
  f.service = () => ({
    start: async () => {
      throw new Error("Detalle interno sintético no publicable");
    },
  });
  const response = await http(f);
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes("Detalle interno"));
});

for (const [code, status] of [
  ["busy", 429],
  ["conflict", 409],
  ["incomplete", 503],
  ["forbidden", 403],
  ["not_found", 404],
]) {
  test(`HTTP: ${code} conserva el bloqueo sin información privada`, async () => {
    const f = httpFixture();
    f.service = () => ({
      start: async () => {
        throw new CreationError(code);
      },
    });
    assert.equal((await http(f)).status, status);
  });
}

test("HTTP local completo: crear, subir dos imágenes y publicar con un guardado", async () => {
  const f = fixture(),
    { request, files } = await requestWithPhotos(2);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const address = server.address(),
        base = `http://127.0.0.1:${address.port}`;
      const response = await handleProductCreation(
        new Request(base + incoming.url, {
          method: incoming.method,
          headers: incoming.headers,
          body: Readable.toWeb(incoming),
          duplex: "half",
        }),
        { enabled: true, origin: base, access: access(), service: () => f.service },
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const selected = request.photos.map((p, i) => ({
      ...p,
      file: new File([files[i]], "synthetic.png", { type: p.mime }),
      preview: null,
    }));
    const saved = await submitProductCreation(
      request,
      selected,
      () => {},
      (url, options) =>
        fetch(base + url, { ...options, headers: { ...options.headers, Origin: base } }),
    );
    assert.equal(saved.state, "completed");
    assert.equal(f.state().products.length, 1);
    assert.equal(f.state().photos.length, 2);
    assert.equal(f.state().products[0].status, "published");
  } finally {
    server.closeAllConnections();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
  assert.equal(server.listening, false);
});

test("Cliente: selección y reselección exacta de archivo, metadatos sin binarios", async () => {
  const file = new File([Buffer.from("archivo sintético para selección local")], "synthetic.png", {
    type: "image/png",
  });
  const photo = await prepareCreationPhoto(file);
  try {
    assert.equal(photo.sha256, digest(Buffer.from(await file.arrayBuffer())));
    assert.ok(photo.preview.startsWith("blob:"));
    const manifest = creationManifest([photo]);
    assert.deepEqual(Object.keys(manifest[0]), ["id", "sha256", "bytes", "mime", "alt"]);
    const repeat = await prepareCreationPhoto(file, manifest[0]);
    URL.revokeObjectURL(repeat.preview);
    assert.equal(repeat.id, photo.id);
    await assert.rejects(
      prepareCreationPhoto(new File(["otro"], "other.png", { type: "image/png" }), manifest[0]),
    );
  } finally {
    URL.revokeObjectURL(photo.preview);
  }
});
for (const file of [
  new File([], "empty.png", { type: "image/png" }),
  new File(["x"], "unsafe.svg", { type: "image/svg+xml" }),
  new File([new Uint8Array(5_000_001)], "big.png", { type: "image/png" }),
]) {
  test(`Cliente: rechaza selección ${file.name}`, async () => {
    await assert.rejects(prepareCreationPhoto(file));
  });
}
test("Cliente: un guardado coordina inicio, archivos ordenados y confirmación", async () => {
  const { request, files } = await requestWithPhotos(2),
    calls = [],
    id = randomUUID();
  const selected = request.photos.map((p, i) => ({
    ...p,
    file: new File([files[i]], "synthetic.png", { type: p.mime }),
    preview: null,
  }));
  const transport = async (url, options) => {
    calls.push({ url, options });
    return Response.json({
      operationId: request.operationId,
      productId: id,
      state: url.includes("finish") ? "completed" : "pending",
    });
  };
  const saved = await submitProductCreation(request, selected, () => {}, transport);
  assert.equal(saved.productId, id);
  assert.equal(calls.length, 4);
  assert.ok(calls[1].url.endsWith(request.photos[0].id));
  assert.ok(calls[2].url.endsWith(request.photos[1].id));
  assert.ok(
    calls.every((c) => c.options.credentials === "same-origin" && c.options.redirect === "error"),
  );
});
test("Cliente: operación completada no vuelve a subir ni finalizar", async () => {
  const { request } = await requestWithPhotos(),
    id = randomUUID();
  let calls = 0;
  await submitProductCreation(
    request,
    [],
    () => {},
    async () => {
      calls++;
      return Response.json({ operationId: request.operationId, productId: id, state: "completed" });
    },
  );
  assert.equal(calls, 1);
});
test("Cliente: fallo de subida no declara éxito ni envía finalización", async () => {
  const { request, files } = await requestWithPhotos();
  const id = randomUUID(),
    calls = [];
  const selected = [
    {
      ...request.photos[0],
      file: new File([files[0]], "synthetic.png", { type: "image/png" }),
      preview: null,
    },
  ];
  await assert.rejects(
    submitProductCreation(
      request,
      selected,
      () => {},
      async (url) => {
        calls.push(url);
        return calls.length === 1
          ? Response.json({ operationId: request.operationId, productId: id, state: "pending" })
          : Response.json({ error: "Subida no confirmada" }, { status: 503 });
      },
    ),
  );
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((c) => c.includes("finish")));
});
test("Cliente: JSON inválido, estado incompleto o identidad diferente nunca son éxito", async () => {
  const { request } = await requestWithPhotos(0, "draft");
  for (const transport of [
    async () => new Response("no-json"),
    async () =>
      Response.json({ operationId: randomUUID(), productId: randomUUID(), state: "completed" }),
    async () =>
      Response.json({ operationId: request.operationId, productId: category.id, state: "pending" }),
  ]) {
    await assert.rejects(submitProductCreation(request, [], () => {}, transport));
  }
});

test("Migración local 0004: huella, destino exacto y permisos mínimos por columnas", async () => {
  const file = await readFile(
    new URL("../../src/db/migrations/0004_product_creation_operations.sql", import.meta.url),
  );
  const sql = file.toString("utf8");
  assert.equal(
    digest(file),
    JSON.parse(DEVELOPMENT_CREATION_SCHEMA_MARKER).migrations[
      "0004_product_creation_operations.sql"
    ],
  );
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /emdbwbiybqbotwdtlula/);
  assert.match(sql, /product_id uuid NOT NULL UNIQUE/);
  assert.match(sql, /ON DELETE RESTRICT/);
  assert.match(sql, /GRANT SELECT ON zuma.product_creation_operations TO zuma_app/);
  assert.match(
    sql,
    /GRANT INSERT\(id,administrator_id,product_id,request_sha256,desired_status,photo_manifest\)/,
  );
  assert.match(
    sql,
    /GRANT UPDATE\(state,updated_at,completed_at,transfer_token,transfer_expires_at\)/,
  );
  assert.doesNotMatch(sql, /GRANT (?:ALL|DELETE|TRUNCATE|UPDATE ON)|ALTER ROLE|storage\.|bytea/);
});
test("Migraciones aplicadas 0001–0003 permanecen idénticas", async () => {
  const hashes = {
    "0001_catalog.sql": "68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb",
    "0002_administration_auth.sql":
      "dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa",
    "0003_product_photos.sql": "2393ccdce8056c221ef1b194ae30f9812d18d67369204c786fe4d1232d2facdc",
  };
  for (const [name, hash] of Object.entries(hashes)) {
    assert.equal(
      digest(await readFile(new URL("../../src/db/migrations/" + name, import.meta.url))),
      hash,
    );
  }
});
