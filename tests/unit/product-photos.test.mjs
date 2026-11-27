import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { NextRequest } from "next/server.js";
import {
  normalizePhoto,
  photoBody,
  PhotoError,
} from "../../src/services/administration/photo-content.ts";
import { ProductPhotos } from "../../src/services/administration/product-photos.ts";
import { ProductPhotoRepository } from "../../src/repositories/product-photos.ts";
import { productStorage, loadProductStorage } from "../../src/lib/product-storage.ts";
import { productStorageConfiguration } from "../../src/config/product-storage.ts";
import { handleProductPhotos } from "../../src/services/administration/photo-http.ts";
import { uploadProductPhoto } from "../../src/lib/product-photo-upload.ts";
import {
  MAX_PHOTO_BYTES,
  MAX_PRODUCT_PHOTOS,
  PHOTO_BASE,
  PHOTO_BUCKET,
} from "../../src/schemas/product-photos.ts";
import {
  DEVELOPMENT_PHOTO_SCHEMA_MARKER,
  DEVELOPMENT_SCHEMA_MARKER,
} from "../../src/config/development-schema.ts";

test("Storage: formato oficial de 31 caracteres tras el prefijo, antes rechazado", () => {
  const input = credentials(),
    key = input.ZUMA_DEV_STORAGE_SECRET_KEY;
  assert.equal(key.length, 41);
  assert.equal(key.slice("sb_secret_".length).length, 31);
  // Regresion del limite incorrecto; nunca imprimir el fixture.
  assert.equal(/^sb_secret_[A-Za-z0-9_-]{32,}$/.test(key), false);
  assert.ok(productStorageConfiguration(input).key === key);
});

test("Storage: acepta todo el alfabeto Base64URL sin transformar el valor", () => {
  for (const segment of ["a".repeat(22), "A".repeat(22), "0".repeat(22), "_-".repeat(11)]) {
    const key = ["sb", "secret", segment, "_-0aZ9xy"].join("_");
    assert.ok(
      productStorageConfiguration({ ...credentials(), ZUMA_DEV_STORAGE_SECRET_KEY: key }).key ===
        key,
    );
  }
});

const parent = "10000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000001";
const origin = "http://127.0.0.1:3001";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const image = (format) =>
  sharp({ create: { width: 16, height: 12, channels: 3, background: "#f4d6df" } })
    .toFormat(format)
    .toBuffer();
function access(authorized = true) {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () =>
      authorized
        ? {
            user: { id: "synthetic-admin" },
            session: {
              id: "synthetic-session",
              userId: "synthetic-admin",
              createdAt: new Date(+now - 1000),
              expiresAt: new Date(+now + 60000),
            },
          }
        : null,
    readBinding: async () => ({ userId: "synthetic-admin", enabled: true }),
  };
}
const actor = {
  administratorId: "synthetic-admin",
  sessionId: "synthetic-session",
  authenticatedAt: new Date(),
};

// Persistencia simulada, exclusivamente en memoria. Ejecuta el repositorio SQL real;
// no certifica que PostgreSQL haya aplicado o ejecutado las restricciones de 0003.
function fixture() {
  let state = {
    product: {
      id: parent,
      status: "draft",
      imageUrl: "https://images.example.invalid/legacy.jpg",
      imageAlt: "Referencia anterior",
    },
    rows: [],
    audits: 0,
  };
  let snapshot,
    unlock,
    tail = Promise.resolve();
  const calls = [],
    events = [],
    objects = new Map();
  const flags = {
    authorized: true,
    auditFails: false,
    uploadFails: false,
    verifyFails: false,
    deleteFails: false,
    commitUncertain: false,
  };
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === "BEGIN") {
        snapshot = structuredClone(state);
        return { command: "BEGIN", rows: [] };
      }
      if (sql === "ROLLBACK") {
        state = snapshot;
        return { command: "ROLLBACK", rows: [] };
      }
      if (sql === "COMMIT") {
        if (flags.commitUncertain) {
          throw new Error("COMMIT sintético incierto");
        }
        return { command: "COMMIT", rows: [] };
      }
      if (sql.startsWith("SET LOCAL")) {
        return { rows: [] };
      }
      if (sql.includes("FOR SHARE OF s")) {
        return { rows: flags.authorized ? [{ allowed: true }] : [] };
      }
      if (sql.startsWith("SELECT id,status")) {
        return { rows: values[0] === state.product.id ? [structuredClone(state.product)] : [] };
      }
      if (sql.startsWith("SELECT id,product_id")) {
        return {
          rows: structuredClone(
            state.rows
              .filter(
                (row) => row.productId === values[0] && (values.length < 2 || row.id === values[1]),
              )
              .sort((a, b) => (a.position ?? 99) - (b.position ?? 99)),
          ),
        };
      }
      if (sql.startsWith("INSERT INTO zuma.product_photos")) {
        events.push("reserve");
        state.rows.push({
          id: values[0],
          productId: values[1],
          objectKey: values[3],
          sha256: values[4],
          bytes: values[5],
          width: values[6],
          height: values[7],
          alt: values[8],
          state: "pending",
          position: null,
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE zuma.product_photos")) {
        const row = state.rows.find(
          (item) => item.productId === values[0] && item.id === values[1],
        );
        assert.ok(row);
        if (sql.includes("state='attached'")) {
          row.state = "attached";
          row.position = values[2];
          events.push("attach");
        } else if (sql.includes("state='deleting'")) {
          row.state = "deleting";
          row.position = null;
          events.push("detach");
        } else {
          row.position = values[2];
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE zuma.products")) {
        state.product.imageUrl = values[1];
        state.product.imageAlt = values[2];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO zuma.admin_audit_events")) {
        if (flags.auditFails) {
          throw new Error("Auditoría sintética fallida");
        }
        state.audits++;
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("DELETE FROM zuma.product_photos")) {
        state.rows = state.rows.filter(
          (row) =>
            !(row.productId === values[0] && row.id === values[1] && row.state === "deleting"),
        );
        return { rows: [], rowCount: 1 };
      }
      throw new Error("Consulta inesperada en persistencia simulada");
    },
    release() {
      unlock();
    },
  };
  const pool = {
    async connect() {
      const before = tail;
      tail = new Promise((resolve) => {
        const release = resolve;
        void before.then(() => {
          unlock = release;
        });
      });
      await before;
      return client;
    },
  };
  const repository = new ProductPhotoRepository(pool);
  const storage = {
    async upload(key, bytes) {
      events.push("upload");
      if (flags.uploadFails) {
        throw new PhotoError("storage_failed");
      }
      assert.ok(!objects.has(key));
      objects.set(key, bytes);
    },
    async verify(key, hash, bytes) {
      events.push("verify");
      if (
        flags.verifyFails ||
        !objects.has(key) ||
        objects.get(key).length !== bytes ||
        digest(objects.get(key)) !== hash
      ) {
        throw new PhotoError("storage_failed");
      }
    },
    async remove(key) {
      events.push("delete");
      if (flags.deleteFails) {
        throw new PhotoError("storage_failed");
      }
      objects.delete(key);
    },
  };
  const service = new ProductPhotos(repository, storage);
  return {
    repository,
    service,
    storage,
    flags,
    calls,
    events,
    objects,
    state: () => state,
    upload: async () =>
      service.upload(access(), parent, await image("png"), "image/png", "Fotografía sintética"),
  };
}

for (const [format, mime] of [
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]) {
  test(`contenido: ${format} real se decodifica y convierte a WebP`, async () => {
    const result = await normalizePhoto(await image(format), mime);
    const metadata = await sharp(result.data).metadata();
    assert.equal(metadata.format, "webp");
    assert.equal(result.sha256, digest(result.data));
    assert.ok(result.width <= 2048 && result.height <= 2048 && result.bytes <= MAX_PHOTO_BYTES);
  });
}
test("contenido: metadatos se retiran y dimensiones se reducen", async () => {
  const bytes = await sharp({
    create: { width: 2100, height: 20, channels: 3, background: "white" },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const result = await normalizePhoto(bytes, "image/jpeg"),
    metadata = await sharp(result.data).metadata();
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.orientation, undefined);
  assert.ok(result.width <= 2048 && result.height <= 2048);
});
for (const [name, bytes, mime] of [
  ["HTML", Buffer.from("<html>no es imagen</html>"), "image/jpeg"],
  ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "image/png"],
  ["cabecera truncada", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
  ["vacío", Buffer.alloc(0), "image/png"],
  ["exceso", Buffer.alloc(MAX_PHOTO_BYTES + 1), "image/png"],
]) {
  test(`contenido: rechaza ${name}`, async () => {
    await assert.rejects(normalizePhoto(bytes, mime), PhotoError);
  });
}
test("contenido: MIME declarado no suplanta al formato real", async () => {
  await assert.rejects(normalizePhoto(await image("png"), "image/jpeg"), PhotoError);
  await assert.rejects(normalizePhoto(await image("jpeg"), "application/octet-stream"), PhotoError);
});
test("contenido: límite de píxeles rechaza imágenes comprimidas excesivas", async () => {
  const bytes = await sharp({
    create: { width: 4500, height: 4500, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  await assert.rejects(normalizePhoto(bytes, "image/png"), PhotoError);
});

test("contenido: WebP animado sintético se rechaza, no se toma solo su primer cuadro", async () => {
  const raw = Buffer.concat([Buffer.alloc(16 * 12 * 4, 180), Buffer.alloc(16 * 12 * 4, 20)]);
  const bytes = await sharp(raw, { raw: { width: 16, height: 24, channels: 4, pageHeight: 12 } })
    .webp({ loop: 0 })
    .toBuffer();
  assert.equal((await sharp(bytes).metadata()).pages, 2);
  await assert.rejects(normalizePhoto(bytes, "image/webp"), PhotoError);
});
test("entrada: límite durante lectura y longitud declarada exacta", async () => {
  const request = (body, headers = {}) =>
    new Request("http://example.invalid", { method: "POST", body, headers });
  assert.equal((await photoBody(request("abc", { "content-length": "3" }), 3)).length, 3);
  await assert.rejects(photoBody(request("abcd"), 3), PhotoError);
  await assert.rejects(photoBody(request("abc", { "content-length": "4" }), 8), PhotoError);
  await assert.rejects(photoBody(request("a", { "content-length": "9999999" })), PhotoError);
  await assert.rejects(photoBody(request("")), PhotoError);
});
test("entrada: cancelación no acepta una lectura incompleta", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    photoBody(
      new Request("http://example.invalid", {
        method: "POST",
        body: "abc",
        signal: controller.signal,
      }),
    ),
    PhotoError,
  );
});
test("flujo: registrar, subir, verificar y vincular, en ese orden", async () => {
  const f = fixture(),
    result = await f.upload();
  assert.deepEqual(f.events, ["reserve", "upload", "verify", "attach"]);
  assert.equal(result.photos.length, 1);
  assert.equal(result.photos[0].position, 0);
  assert.equal(f.state().audits, 1);
  assert.equal(result.primaryImage.url, result.photos[0].url);
  const visible = JSON.stringify(result);
  assert.ok(
    !visible.includes("sha256") &&
      !visible.includes("objectKey") &&
      !visible.includes("acquisitionCost"),
  );
  assert.ok(
    f.calls.some((call) => call.sql.includes("FOR UPDATE")) &&
      f.calls.some((call) => call.sql.includes("FOR SHARE OF s")),
  );
});
for (const flag of ["uploadFails", "verifyFails"]) {
  test(`recuperación: ${flag} conserva pendiente y la referencia anterior`, async () => {
    const f = fixture();
    f.flags[flag] = true;
    await assert.rejects(f.upload());
    assert.equal(f.state().rows[0].state, "pending");
    assert.equal(f.state().product.imageUrl, "https://images.example.invalid/legacy.jpg");
    assert.ok(!f.events.includes("attach") && !f.events.includes("delete"));
  });
}
test("recuperación: fallo de auditoría revierte vínculo sin borrar objeto", async () => {
  const f = fixture();
  f.flags.auditFails = true;
  await assert.rejects(f.upload());
  assert.equal(f.state().rows[0].state, "pending");
  assert.equal(f.objects.size, 1);
  assert.ok(f.calls.some((call) => call.sql === "ROLLBACK"));
  f.flags.auditFails = false;
  await f.service.recover(access(), parent, f.state().rows[0].id);
  assert.equal(f.state().rows[0].state, "attached");
});
test("recuperación: COMMIT incierto nunca dispara borrado compensatorio", async () => {
  const f = fixture(),
    original = f.repository.attach.bind(f.repository);
  f.repository.attach = async (...args) => {
    f.flags.commitUncertain = true;
    return original(...args);
  };
  await assert.rejects(f.upload());
  assert.equal(f.objects.size, 1);
  assert.ok(!f.events.includes("delete"));
});
test("galería: ordenar y seleccionar principal conserva todos los miembros", async () => {
  const f = fixture();
  await f.upload();
  await f.upload();
  const ids = f
    .state()
    .rows.map((row) => row.id)
    .reverse();
  const result = await f.service.reorder(access(), parent, { ids });
  assert.equal(result.photos[0].id, ids[0]);
  assert.equal(result.primaryImage.url, result.photos[0].url);
  await assert.rejects(f.service.reorder(access(), parent, { ids: [ids[0]] }));
  await assert.rejects(f.service.reorder(access(), parent, { ids: [ids[0], ids[0]] }));
  await assert.rejects(f.service.reorder(access(), parent, { ids: [randomUUID(), ids[1]] }));
});
test("galería: orden vacío no elimina una referencia HTTPS previa", async () => {
  const f = fixture();
  await f.service.reorder(access(), parent, { ids: [] });
  assert.equal(f.state().product.imageUrl, "https://images.example.invalid/legacy.jpg");
});
test("eliminación: primero desvincula, después borra, sin URL inexistente en el producto", async () => {
  const f = fixture();
  await f.upload();
  f.events.length = 0;
  await f.service.remove(access(), parent, f.state().rows[0].id);
  assert.deepEqual(f.events, ["detach", "delete"]);
  assert.equal(f.state().product.imageUrl, null);
  assert.equal(f.objects.size, 0);
  assert.equal(f.state().rows.length, 0);
});
test("eliminación: última foto publicada bloquea sin tocar Storage", async () => {
  const f = fixture();
  await f.upload();
  f.state().product.status = "published";
  await assert.rejects(f.service.remove(access(), parent, f.state().rows[0].id));
  assert.equal(f.objects.size, 1);
  assert.equal(f.state().rows[0].state, "attached");
  assert.ok(!f.events.includes("delete"));
});
test("eliminación: fallo remoto conserva tarea, reintento explícito la completa", async () => {
  const f = fixture();
  await f.upload();
  f.flags.deleteFails = true;
  const id = f.state().rows[0].id;
  await assert.rejects(f.service.remove(access(), parent, id));
  assert.equal(f.state().rows[0].state, "deleting");
  assert.equal(f.state().product.imageUrl, null);
  f.flags.deleteFails = false;
  await f.service.remove(access(), parent, id);
  assert.equal(f.state().rows.length, 0);
  assert.equal(f.objects.size, 0);
});
test("límites: subidas concurrentes simuladas no superan ocho registros", async () => {
  const f = fixture();
  const normalized = await normalizePhoto(await image("png"), "image/png");
  const results = await Promise.allSettled(
    Array.from({ length: MAX_PRODUCT_PHOTOS + 1 }, () => {
      const id = randomUUID();
      return f.repository.reserve(
        {
          id,
          productId: parent,
          objectKey: `products/${parent}/${id}.webp`,
          sha256: normalized.sha256,
          bytes: normalized.bytes,
          width: normalized.width,
          height: normalized.height,
          alt: "Fotografía sintética",
          state: "pending",
          position: null,
        },
        actor,
      );
    }),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 8);
  assert.equal(f.state().rows.length, 8);
  assert.equal(f.objects.size, 0);
  assert.equal(new Set(f.state().rows.map((row) => row.objectKey)).size, 8);
});
test("autorización: revocación en transacción bloquea antes de subir", async () => {
  const f = fixture();
  f.flags.authorized = false;
  await assert.rejects(f.upload());
  assert.equal(f.objects.size, 0);
  assert.equal(f.state().rows.length, 0);
});
test("autorización: datos ajenos no permiten descargar o borrar objetos", async () => {
  const f = fixture();
  await f.upload();
  await assert.rejects(f.service.remove(access(), other, f.state().rows[0].id));
  await assert.rejects(f.service.remove(access(false), parent, f.state().rows[0].id));
  assert.equal(f.objects.size, 1);
});

// Formato sintético, sin emisión ni autenticidad de Supabase. Nunca una clave real.
function credentials() {
  return {
    ZUMA_DEV_STORAGE_PROJECT_REF: "emdbwbiybqbotwdtlula",
    ZUMA_DEV_STORAGE_ENABLED: "true",
    ZUMA_DEV_STORAGE_SECRET_KEY: ["sb", "secret", "synthetic".padEnd(22, "x"), "notvalid"].join(
      "_",
    ),
  };
}
test("configuración: destino exclusivo y activación explícita, sin parámetros adicionales", () => {
  assert.ok(productStorageConfiguration(credentials()).key.length > 0);
  for (const value of [
    {},
    { ...credentials(), ZUMA_DEV_STORAGE_PROJECT_REF: "other" },
    { ...credentials(), ZUMA_DEV_STORAGE_ENABLED: "false" },
    { ...credentials(), endpoint: "https://other.supabase.co/storage/v1" },
    { ...credentials(), bucket: "other" },
    { ...credentials(), NEXT_PUBLIC_SUPABASE_SECRET_KEY: "not-allowed" },
    { ...credentials(), ZUMA_DEV_STORAGE_SERVICE_KEY: "legacy-variable-not-allowed" },
  ]) {
    assert.throws(() => productStorageConfiguration(value), PhotoError);
  }
});
test("configuración: ausente nunca utiliza una clave global ni otro archivo", async () => {
  await assert.rejects(loadProductStorage("./not-a-storage-config-directory"), PhotoError);
});

test("configuración: lector privado acepta clave moderna sintética y rechaza nombre heredado", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "zuma-storage-config-test-"));
  try {
    const input = credentials(),
      file = path.join(directory, ".env.zuma-storage.local");
    const serialize = (values) =>
      Object.entries(values)
        .map(([name, value]) => `${name}=${value}`)
        .join("\n");
    await writeFile(file, serialize(input), { mode: 0o600, flag: "wx" });
    let calls = 0;
    const transport = globalThis.fetch;
    globalThis.fetch = async () => {
      calls++;
      throw new Error("Red no autorizada al leer configuración");
    };
    try {
      const storage = await loadProductStorage(directory);
      assert.equal(typeof storage.upload, "function");
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = transport;
    }
    const legacy = { ...input, ZUMA_DEV_STORAGE_SERVICE_KEY: input.ZUMA_DEV_STORAGE_SECRET_KEY };
    delete legacy.ZUMA_DEV_STORAGE_SECRET_KEY;
    await writeFile(file, serialize(legacy));
    await assert.rejects(loadProductStorage(directory), PhotoError);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const [name, value] of [
  ["ausente", undefined],
  ["vacía", ""],
  ["prefijo sin clave", "sb_secret_"],
  ["demasiado corta", "sb_secret_synthetic"],
  ["excesiva", "sb_secret_" + "synthetic".repeat(40)],
  ["publicable", credentials().ZUMA_DEV_STORAGE_SECRET_KEY.replace("secret", "publishable")],
  ["espacios", credentials().ZUMA_DEV_STORAGE_SECRET_KEY + " "],
  ["inyección de cabecera", credentials().ZUMA_DEV_STORAGE_SECRET_KEY + "\r\nX-Injected: yes"],
  ["enmascarada", "sb_secret_" + "*".repeat(40)],
  ["JWT heredado", ["synthetic", "not-a-real-jwt", "not-signed"].join(".")],
  ["separador ausente", ["sb", "secret", "x".repeat(30)].join("_")],
  ["segmento aleatorio corto", ["sb", "secret", "x".repeat(21), "notvalid"].join("_")],
  ["segmento aleatorio largo", ["sb", "secret", "x".repeat(23), "notvalid"].join("_")],
  ["checksum corto", ["sb", "secret", "x".repeat(22), "invalid"].join("_")],
  ["checksum largo", ["sb", "secret", "x".repeat(22), "notvalidx"].join("_")],
  ["espacio inicial", " " + credentials().ZUMA_DEV_STORAGE_SECRET_KEY],
  ["BOM", "\ufeff" + credentials().ZUMA_DEV_STORAGE_SECRET_KEY],
  ["Unicode", credentials().ZUMA_DEV_STORAGE_SECRET_KEY.replace("notvalid", "inv\u00e1lida")],
  ["LF final", credentials().ZUMA_DEV_STORAGE_SECRET_KEY + "\n"],
  ["CR final", credentials().ZUMA_DEV_STORAGE_SECRET_KEY + "\r"],
  ["CRLF final", credentials().ZUMA_DEV_STORAGE_SECRET_KEY + "\r\n"],
  ["control", credentials().ZUMA_DEV_STORAGE_SECRET_KEY.replace("notvalid", "invalid\u0000")],
  ["base64 no URL", credentials().ZUMA_DEV_STORAGE_SECRET_KEY.replace("notvalid", "invalid+")],
]) {
  test(`configuración: clave ${name} bloqueada sin exponer el valor`, () => {
    assert.throws(
      () => productStorageConfiguration({ ...credentials(), ZUMA_DEV_STORAGE_SECRET_KEY: value }),
      (error) =>
        error instanceof PhotoError &&
        error.code === "unavailable" &&
        !String(error).includes("sb_secret_"),
    );
  });
}

test("Storage: rechaza rutas, proyectos y buckets inyectados antes del transporte", async () => {
  let calls = 0;
  const storage = productStorage(productStorageConfiguration(credentials()), async () => {
    calls++;
    throw new Error("Transporte no permitido en ruta inválida");
  });
  for (const key of [
    "../other-bucket/object.webp",
    `https://other.supabase.co/storage/v1/object/${PHOTO_BUCKET}/image.webp`,
    `other-bucket/products/${parent}/${other}.webp`,
    `products/${parent}/../../other.webp`,
    `products/${parent}/${other}.webp?apikey=injected`,
  ]) {
    await assert.rejects(storage.upload(key, Buffer.from("synthetic")));
    await assert.rejects(storage.verify(key, digest(Buffer.from("synthetic")), 9));
    await assert.rejects(storage.remove(key));
  }
  assert.equal(calls, 0);
});

for (const status of [401, 403]) {
  test(`Storage: clave rechazada por destino (${status}) bloquea sin exponer diagnóstico`, async () => {
    const config = productStorageConfiguration(credentials());
    let calls = 0;
    const storage = productStorage(config, async (url) => {
      calls++;
      assert.equal(new URL(url).hostname, "emdbwbiybqbotwdtlula.supabase.co");
      return Response.json({ message: config.key }, { status });
    });
    const key = `products/${parent}/${other}.webp`;
    for (const run of [
      () => storage.upload(key, Buffer.from("synthetic")),
      () => storage.verify(key, digest(Buffer.from("synthetic")), 9),
      () => storage.remove(key),
    ]) {
      await assert.rejects(
        run,
        (error) => error instanceof PhotoError && !String(error).includes(config.key),
      );
    }
    assert.equal(calls, 3);
  });
}

for (const [method, query] of [
  ["GET", ""],
  ["POST", ""],
  ["POST", `?action=recover&id=${other}`],
  ["PATCH", ""],
  ["DELETE", ""],
]) {
  for (const state of ["sin sesión", "expirada", "administrador deshabilitado"]) {
    test(`HTTP: ${method}${query ? " recuperación" : ""} ${state} no carga configuración ni llama a Storage`, async () => {
      const authorization = access(state !== "sin sesión");
      if (state === "expirada") {
        const read = authorization.readSession;
        authorization.readSession = async () => {
          const result = await read();
          result.session.expiresAt = new Date(0);
          return result;
        };
      }
      if (state === "administrador deshabilitado") {
        authorization.readBinding = async () => ({ userId: "synthetic-admin", enabled: false });
      }
      const incoming = new NextRequest(`${origin}/api/admin/products/${parent}/photos${query}`, {
        method,
        headers: { origin, host: "127.0.0.1:3001", "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: "{}" }),
      });
      // La subida exige un MIME de imagen; esta prueba alcanza la autorización.
      if (method === "POST" && !query) {
        incoming.headers.set("content-type", "image/png");
      }
      let called = 0;
      const response = await handleProductPhotos(incoming, parent, {
        origin,
        access: authorization,
        service: async () => {
          called++;
          throw new Error("Dependencia prohibida sin autorización");
        },
      });
      assert.equal(response.status, state === "administrador deshabilitado" ? 403 : 401);
      assert.equal(called, 0);
      assert.equal(incoming.bodyUsed, false);
      assert.equal((await response.text()).includes("sb_secret_"), false);
    });
  }
}

for (const method of ["POST", "PATCH", "DELETE"]) {
  test(`HTTP: ${method} exige Origin exacto antes de cargar la clave`, async () => {
    for (const browserOrigin of [
      null,
      "http://localhost:3001",
      "http://127.0.0.1:3002",
      "https://127.0.0.1:3001",
      "https://external.example.invalid",
    ]) {
      const headers = new Headers({
        host: "127.0.0.1:3001",
        "content-type": method === "POST" ? "image/png" : "application/json",
      });
      if (browserOrigin !== null) {
        headers.set("origin", browserOrigin);
      }
      let called = 0;
      const response = await handleProductPhotos(
        new NextRequest(`${origin}/api/admin/products/${parent}/photos`, {
          method,
          headers,
          body: "{}",
        }),
        parent,
        {
          origin,
          access: access(),
          service: async () => {
            called++;
            throw new Error();
          },
        },
      );
      assert.equal(response.status, 403);
      assert.equal(called, 0);
    }
  });
}
test("Storage: endpoint fijo, sin sobrescritura, verificación SHA-256 y ausencia tras borrar", async () => {
  const key = `products/${parent}/${randomUUID()}.webp`,
    data = Buffer.from("contenido sintético para transporte simulado"),
    calls = [];
  const config = productStorageConfiguration(credentials());
  let removed = false;
  const storage = productStorage(config, async (url, options) => {
    calls.push({ url, method: options.method });
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, "https://emdbwbiybqbotwdtlula.supabase.co");
    assert.equal(endpoint.search, "");
    assert.ok(
      [
        `${PHOTO_BASE}/object/${PHOTO_BUCKET}/${key}`,
        `${PHOTO_BASE}/object/authenticated/${PHOTO_BUCKET}/${key}`,
        `${PHOTO_BASE}/object/${PHOTO_BUCKET}`,
      ].includes(url),
    );
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-upsert"], "false");
    assert.equal(options.cache, "no-store");
    const headers = new Headers(options.headers);
    assert.ok(headers.get("apikey") === config.key);
    assert.equal(headers.has("authorization"), false);
    assert.equal(String(options.body).includes(config.key), false);
    if (options.method === "POST") {
      return Response.json({ Key: `${PHOTO_BUCKET}/${key}` });
    }
    if (options.method === "DELETE") {
      assert.deepEqual(JSON.parse(options.body), { prefixes: [key] });
      removed = true;
      return Response.json([]);
    }
    return removed ? Response.json({ code: "NoSuchKey" }, { status: 404 }) : new Response(data);
  });
  await storage.upload(key, data);
  await storage.verify(key, digest(data), data.length);
  await storage.remove(key);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["POST", "GET", "DELETE", "GET"],
  );
});
for (const mode of [
  "network",
  "invalid-report",
  "wrong-key",
  "wrong-bytes",
  "delete-unconfirmed",
]) {
  test(`Storage: ${mode} falla de forma controlada`, async () => {
    const config = productStorageConfiguration(credentials()),
      key = `products/${parent}/${randomUUID()}.webp`;
    const storage = productStorage(config, async (_url, options) => {
      if (mode === "network") {
        throw new Error(config.key);
      }
      if (mode === "invalid-report") {
        return new Response("{broken");
      }
      if (mode === "wrong-key") {
        return Response.json({ Key: "other/object" });
      }
      if (options.method === "DELETE") {
        return Response.json([]);
      }
      return new Response("wrong");
    });
    const operation =
      mode === "delete-unconfirmed"
        ? () => storage.remove(key)
        : mode === "wrong-bytes"
          ? () => storage.verify(key, digest(Buffer.from("expected")), 8)
          : () => storage.upload(key, Buffer.from("data"));
    await assert.rejects(
      operation,
      (error) => error instanceof PhotoError && !String(error).includes(config.key),
    );
  });
}
test("HTTP: autorización antes de leer el archivo o cargar Storage", async () => {
  const incoming = new NextRequest(
    origin + "/api/admin/products/" + parent + "/photos?alt=Prueba",
    {
      method: "POST",
      headers: { origin, host: "127.0.0.1:3001", "content-type": "image/png" },
      body: "synthetic",
    },
  );
  let called = 0;
  const result = await handleProductPhotos(incoming, parent, {
    origin,
    access: access(false),
    service: async () => {
      called++;
      throw new Error();
    },
  });
  assert.equal(result.status, 401);
  assert.equal(incoming.bodyUsed, false);
  assert.equal(called, 0);
});
test("HTTP: CSRF con imagen no amplía los orígenes autorizados", async () => {
  for (const browserOrigin of ["http://localhost:3001", "https://attacker.example.invalid"]) {
    let called = 0;
    const incoming = new NextRequest(
      origin + "/api/admin/products/" + parent + "/photos?alt=Prueba",
      {
        method: "POST",
        headers: { origin: browserOrigin, host: "127.0.0.1:3001", "content-type": "image/png" },
        body: "synthetic",
      },
    );
    const result = await handleProductPhotos(incoming, parent, {
      origin,
      access: access(),
      service: async () => {
        called++;
        throw new Error();
      },
    });
    assert.equal(result.status, 403);
    assert.equal(called, 0);
    assert.equal(incoming.bodyUsed, false);
  }
});
test("HTTP: subida real con imagen sintética y persistencia simulada", async () => {
  const f = fixture();
  const incoming = new NextRequest(
    origin + "/api/admin/products/" + parent + "/photos?alt=Prueba",
    {
      method: "POST",
      headers: { origin, host: "127.0.0.1:3001", "content-type": "image/png" },
      body: new Uint8Array(await image("png")),
    },
  );
  const result = await handleProductPhotos(incoming, parent, {
    origin,
    access: access(),
    service: async () => f.service,
  });
  assert.equal(result.status, 201);
  assert.equal((await result.json()).photos.length, 1);
  assert.equal(result.headers.get("cache-control"), "no-store, private");
  assert.equal(result.headers.getSetCookie().length, 0);
});

test("HTTP: error de transporte con clave sintética no expone cabeceras ni secretos", async () => {
  const f = fixture(),
    config = productStorageConfiguration(credentials());
  const service = new ProductPhotos(
    f.repository,
    productStorage(config, async () => {
      throw new Error(config.key);
    }),
  );
  const request = new NextRequest(`${origin}/api/admin/products/${parent}/photos?alt=Prueba`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3001", "content-type": "image/png" },
    body: new Uint8Array(await image("png")),
  });
  const response = await handleProductPhotos(request, parent, {
    origin,
    access: access(),
    service: async () => service,
  });
  assert.equal(response.status, 503);
  assert.equal((await response.text()).includes(config.key), false);
  assert.equal(JSON.stringify([...response.headers]).includes(config.key), false);
  assert.equal(f.state().rows[0].state, "pending");
});
test("contrato: migración 0003 revisada, sin modificación de migraciones aplicadas", async () => {
  const migration = await readFile(
    new URL("../../src/db/migrations/0003_product_photos.sql", import.meta.url),
  );
  const marker = JSON.parse(DEVELOPMENT_PHOTO_SCHEMA_MARKER);
  assert.equal(marker.migrations["0003_product_photos.sql"], digest(migration));
  assert.equal(marker.contractVersion, 3);
  assert.equal(JSON.parse(DEVELOPMENT_SCHEMA_MARKER).contractVersion, 2);
  const sql = migration.toString("utf8");
  const base = JSON.parse(DEVELOPMENT_SCHEMA_MARKER);
  for (const required of [base.purpose, base.projectRef, ...Object.values(base.migrations)]) {
    assert.ok(sql.includes(`'${required}'`));
  }
  assert.match(sql, /'contractVersion',\s*2/);
  assert.ok(
    sql.includes("DEFERRABLE INITIALLY DEFERRED") &&
      sql.includes("pg_advisory_xact_lock") &&
      sql.includes("IS DISTINCT FROM"),
  );
  assert.ok(!/CREATE (?:SCHEMA|ROLE|POLICY)|storage\.objects|DROP TABLE/.test(sql));
});

test("contenido: se limita el número de decodificadores simultáneos", async () => {
  const bytes = await image("png");
  const results = await Promise.allSettled(
    Array.from({ length: 3 }, () => normalizePhoto(bytes, "image/png")),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
  assert.ok(
    results.some((result) => result.status === "rejected" && result.reason.code === "busy"),
  );
});
test("entrada: error del stream no produce una fotografía parcial", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.error(new Error("Lectura sintética fallida"));
    },
  });
  await assert.rejects(
    photoBody(new Request(origin, { method: "POST", body, duplex: "half" })),
    PhotoError,
  );
});
test("repositorio: clave ajena y producto inexistente no se reservan", async () => {
  const f = fixture(),
    bytes = await normalizePhoto(await image("png"), "image/png"),
    id = randomUUID();
  const row = {
    id,
    productId: parent,
    objectKey: `products/${other}/${id}.webp`,
    sha256: bytes.sha256,
    bytes: bytes.bytes,
    width: bytes.width,
    height: bytes.height,
    alt: "Prueba",
    state: "pending",
    position: null,
  };
  await assert.rejects(f.repository.reserve(row, actor));
  await assert.rejects(f.repository.reserve({ ...row, productId: other }, actor));
  assert.equal(f.state().rows.length, 0);
});
test("recuperación: repetición explícita no duplica un vínculo ya confirmado", async () => {
  const f = fixture();
  await f.upload();
  const id = f.state().rows[0].id;
  await f.service.recover(access(), parent, id);
  await f.service.recover(access(), parent, id);
  assert.equal(f.state().rows.length, 1);
  assert.equal(f.state().audits, 1);
});
test("HTTP: sin configuración nunca informa una subida exitosa", async () => {
  const incoming = new NextRequest(
    origin + "/api/admin/products/" + parent + "/photos?alt=Prueba",
    {
      method: "POST",
      headers: { origin, host: "127.0.0.1:3001", "content-type": "image/png" },
      body: "synthetic",
    },
  );
  const response = await handleProductPhotos(incoming, parent, {
    origin,
    access: access(),
    service: async () => {
      throw new PhotoError("unavailable");
    },
  });
  assert.equal(response.status, 503);
  assert.equal(incoming.bodyUsed, false);
});
test("HTTP: sesión antigua exige autenticarse antes de cargar Storage", async () => {
  const old = access(),
    now = new Date();
  old.now = () => now;
  old.readSession = async () => ({
    user: { id: "synthetic-admin" },
    session: {
      id: "synthetic-session",
      userId: "synthetic-admin",
      createdAt: new Date(+now - 6 * 60000),
      expiresAt: new Date(+now + 60000),
    },
  });
  let calls = 0;
  const incoming = new NextRequest(
    origin + "/api/admin/products/" + parent + "/photos?alt=Prueba",
    {
      method: "POST",
      headers: { origin, host: "127.0.0.1:3001", "content-type": "image/png" },
      body: "synthetic",
    },
  );
  const response = await handleProductPhotos(incoming, parent, {
    origin,
    access: old,
    service: async () => {
      calls++;
      throw new Error();
    },
  });
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
  assert.equal(incoming.bodyUsed, false);
});
test("HTTP: lista, orden, recuperación y eliminación usan autorización y repositorio simulados", async () => {
  const f = fixture();
  await f.upload();
  const id = f.state().rows[0].id;
  const request = (method, query = "", body) =>
    new NextRequest(`${origin}/api/admin/products/${parent}/photos${query}`, {
      method,
      headers: { origin, host: "127.0.0.1:3001", "content-type": "application/json" },
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  const deps = { origin, access: access(), service: async () => f.service };
  for (const incoming of [
    request("GET"),
    request("PATCH", "", { ids: [id] }),
    request("POST", `?action=recover&id=${id}`),
    request("DELETE", `?id=${id}`),
  ]) {
    const response = await handleProductPhotos(incoming, parent, deps);
    assert.equal(response.status, 200);
    assert.equal(response.headers.getSetCookie().length, 0);
  }
  assert.equal(f.state().rows.length, 0);
});
test("Storage: un 404 de bucket o permisos no confirma eliminación del objeto", async () => {
  const key = `products/${parent}/${randomUUID()}.webp`;
  const storage = productStorage(
    productStorageConfiguration(credentials()),
    async (_url, options) =>
      options.method === "DELETE"
        ? Response.json([])
        : Response.json({ code: "NoSuchBucket" }, { status: 404 }),
  );
  await assert.rejects(storage.remove(key), PhotoError);
});
test("cliente: no importa configuración privada y no comunica éxito al llegar al 100%", async () => {
  const ui = await readFile(
    new URL("../../src/components/admin/product-photos.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    !ui.includes("SERVICE_KEY") &&
      !ui.includes("SECRET_KEY") &&
      !ui.includes("product-storage") &&
      !ui.includes("process.env"),
  );
  assert.ok(ui.includes("aún no confirmado") && ui.includes("revokeObjectURL"));
});

// Solo el GET autenticado posterior a un DELETE exitoso acredita ausencia.
for (const [name, status, body] of [
  ["moderno", 404, { code: "NoSuchKey" }],
  ["moderno numerico", 404, { code: "NoSuchKey", statusCode: 404 }],
  ["moderno textual", 404, { code: "NoSuchKey", statusCode: "404" }],
  ["REST observado", 400, { code: "NoSuchKey", statusCode: "404", error: "not_found" }],
  ["REST numerico", 400, { code: "NoSuchKey", statusCode: 404, error: "not_found" }],
  ["REST error identificado", 400, { code: "NoSuchKey", statusCode: 404, error: "NoSuchKey" }],
]) {
  test("Storage ausencia reconocida: " + name, async () => {
    const calls = [];
    const storage = productStorage(
      productStorageConfiguration(credentials()),
      async (_url, options) => {
        calls.push(options.method);
        return options.method === "DELETE" ? Response.json([]) : Response.json(body, { status });
      },
    );
    await storage.remove("products/" + parent + "/" + other + ".webp");
    assert.deepEqual(calls, ["DELETE", "GET"]);
  });
}
for (const status of [400, 404]) {
  for (const code of [
    "NoSuchBucket",
    "NoSuchUpload",
    "TenantNotFound",
    "InvalidJWT",
    "AccessDenied",
    "InternalError",
    "InvalidRequest",
    "InvalidKey",
    "not_found",
  ]) {
    test("Storage ausencia rechazada: HTTP " + status + " / " + code, async () => {
      const storage = productStorage(
        productStorageConfiguration(credentials()),
        async (_url, options) =>
          options.method === "DELETE"
            ? Response.json([])
            : Response.json({ code, statusCode: "404" }, { status }),
      );
      await assert.rejects(
        storage.remove("products/" + parent + "/" + other + ".webp"),
        PhotoError,
      );
    });
  }
}
for (const [name, status, body] of [
  ["400 sin estado semantico", 400, { code: "NoSuchKey" }],
  ["400 generico", 400, { statusCode: "404", error: "not_found" }],
  ["401 contradictorio", 401, { code: "NoSuchKey", statusCode: "404" }],
  ["403 contradictorio", 403, { code: "NoSuchKey", statusCode: "404" }],
  ["429 contradictorio", 429, { code: "NoSuchKey", statusCode: "404" }],
  ["500 contradictorio", 500, { code: "NoSuchKey", statusCode: "404" }],
  ["503 contradictorio", 503, { code: "NoSuchKey", statusCode: "404" }],
  ["200 no acredita ausencia", 200, { code: "NoSuchKey", statusCode: "404" }],
  ["estado distinto", 404, { code: "NoSuchKey", statusCode: 403 }],
  ["estado ambiguo", 400, { code: "NoSuchKey", statusCode: "404 " }],
  ["alias contradictorio", 404, { code: "NoSuchKey", httpStatusCode: 401 }],
  ["alias no sustituye estado", 400, { code: "NoSuchKey", httpStatusCode: 404 }],
  ["permiso contradictorio", 404, { code: "NoSuchKey", error: "AccessDenied" }],
  [
    "autenticacion contradictoria",
    400,
    { code: "NoSuchKey", statusCode: "404", error: "InvalidJWT" },
  ],
  ["cuerpo nulo", 404, null],
  ["lista", 404, [{ code: "NoSuchKey" }]],
  ["texto", 404, "NoSuchKey"],
]) {
  test("Storage ausencia ambigua bloqueada: " + name, async () => {
    const storage = productStorage(
      productStorageConfiguration(credentials()),
      async (_url, options) =>
        options.method === "DELETE" ? Response.json([]) : Response.json(body, { status }),
    );
    await assert.rejects(storage.remove("products/" + parent + "/" + other + ".webp"), PhotoError);
  });
}
for (const mode of ["html", "sin-content-type", "JSON roto", "excesivo", "red", "lectura"]) {
  test("Storage verificacion bloqueada sin exponer diagnostico: " + mode, async () => {
    const config = productStorageConfiguration(credentials());
    const storage = productStorage(config, async (_url, options) => {
      if (options.method === "DELETE") {
        return Response.json([]);
      }
      if (mode === "red") {
        throw new Error(config.key);
      }
      if (mode === "lectura") {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error(config.key));
            },
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        mode === "JSON roto"
          ? "{"
          : mode === "excesivo"
            ? "x".repeat(8193)
            : JSON.stringify({ code: "NoSuchKey" }),
        {
          status: 404,
          headers:
            mode === "sin-content-type"
              ? {}
              : { "content-type": mode === "html" ? "text/html" : "application/json" },
        },
      );
    });
    await assert.rejects(
      storage.remove("products/" + parent + "/" + other + ".webp"),
      (e) =>
        e instanceof PhotoError &&
        !String(e).includes(config.key) &&
        !JSON.stringify(e).includes(config.key),
    );
  });
}
for (const status of [400, 401, 403, 404, 500]) {
  test("Storage DELETE fallido no se interpreta como ausencia: " + status, async () => {
    let calls = 0;
    const storage = productStorage(productStorageConfiguration(credentials()), async () => {
      calls++;
      return Response.json({ code: "NoSuchKey", statusCode: "404" }, { status });
    });
    await assert.rejects(storage.remove("products/" + parent + "/" + other + ".webp"), PhotoError);
    assert.equal(calls, 1);
  });
}
for (const accepted of [true, false]) {
  test(
    "integracion simulada: deleting con objeto ausente " +
      (accepted ? "finaliza" : "ambiguo conserva tarea"),
    async () => {
      const f = fixture();
      await f.upload();
      const row = f.state().rows[0];
      await f.repository.markDeleting(parent, row.id, actor);
      f.objects.delete(row.objectKey); // Proveedor ya borro; falta confirmar.
      const previousAuditCount = f.state().audits,
        calls = [];
      const config = productStorageConfiguration(credentials());
      const storage = productStorage(config, async (_url, options) => {
        calls.push(options.method);
        return options.method === "DELETE"
          ? Response.json([])
          : Response.json(
              accepted
                ? { code: "NoSuchKey", statusCode: "404", error: "not_found" }
                : { code: "NoSuchBucket", statusCode: "404" },
              { status: 400 },
            );
      });
      const service = new ProductPhotos(f.repository, storage);
      const request = new NextRequest(
        origin + "/api/admin/products/" + parent + "/photos?id=" + row.id,
        {
          method: "DELETE",
          headers: { origin, host: new URL(origin).host, "content-type": "application/json" },
          body: "{}",
        },
      );
      const response = await handleProductPhotos(request, parent, {
        origin,
        access: access(),
        service: async () => service,
      });
      assert.equal(response.status, accepted ? 200 : 503);
      assert.equal(f.state().rows.length, accepted ? 0 : 1);
      if (!accepted) {
        assert.equal(f.state().rows[0].state, "deleting");
      }
      assert.equal(f.state().audits, previousAuditCount);
      assert.equal(f.state().product.imageUrl, null);
      assert.deepEqual(calls, ["DELETE", "GET"]);
      assert.equal((await response.text()).includes(config.key), false);
    },
  );
}
test("integracion simulada: recuperar deleting conserva autorizacion transaccional", async () => {
  const f = fixture();
  await f.upload();
  const row = f.state().rows[0];
  await f.repository.markDeleting(parent, row.id, actor);
  f.flags.authorized = false;
  let calls = 0;
  const storage = productStorage(productStorageConfiguration(credentials()), async () => {
    calls++;
    return Response.json({ code: "NoSuchKey", statusCode: "404" }, { status: 400 });
  });
  await assert.rejects(new ProductPhotos(f.repository, storage).remove(access(), parent, row.id));
  assert.equal(calls, 0);
  assert.equal(f.state().rows[0].state, "deleting");
});

function xhrFixture() {
  return {
    upload: {},
    status: 201,
    responseText: "",
    sent: false,
    open(method, endpoint) {
      assert.equal(method, "POST");
      assert.ok(endpoint.startsWith("/api/admin/products/"));
    },
    setRequestHeader(name, value) {
      assert.equal(name, "Content-Type");
      assert.equal(value, "image/png");
    },
    send(file) {
      this.sent = file instanceof File;
    },
  };
}

test("Storage: consulta previa reconoce únicamente ausencia inequívoca y nunca escribe", async () => {
  const key = `products/${parent}/${other}.webp`;
  for (const [status, report, missing] of [
    [400, { code: "NoSuchKey", statusCode: 404 }, true],
    [404, { code: "NoSuchKey", statusCode: "404" }, true],
    [400, { code: "NoSuchKey" }, false],
    [400, { code: "NoSuchBucket", statusCode: 404 }, false],
    [400, { code: "AccessDenied", statusCode: 404 }, false],
    [401, { code: "NoSuchKey", statusCode: 404 }, false],
    [403, { code: "NoSuchKey", statusCode: 404 }, false],
    [500, { code: "NoSuchKey", statusCode: 404 }, false],
    [400, { code: "NoSuchKey", statusCode: 404, httpStatusCode: 403 }, false],
  ]) {
    const calls = [];
    const storage = productStorage(
      productStorageConfiguration(credentials()),
      async (_url, options) => {
        calls.push(options.method);
        return Response.json(report, { status });
      },
    );
    if (missing) {
      assert.equal(await storage.verifyIfPresent(key, "a".repeat(64), 1), false);
    } else {
      await assert.rejects(storage.verifyIfPresent(key, "a".repeat(64), 1), PhotoError);
    }
    assert.deepEqual(calls, ["GET"]);
  }
});
function galleryResponse() {
  const id = randomUUID(),
    url = `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/products/${parent}/${id}.webp`;
  return {
    photos: [{ id, url, alt: "Prueba", state: "attached", position: 0 }],
    primaryImage: { url, alt: "Prueba" },
  };
}
test("cliente: progreso al 100% espera confirmación 201 y un informe válido", async () => {
  const request = xhrFixture(),
    progress = [];
  let settled = false;
  const promise = uploadProductPhoto(
    request,
    `/api/admin/products/${parent}/photos`,
    new File(["synthetic"], "example.png", { type: "image/png" }),
    (value) => progress.push(value),
  );
  void promise.then(() => {
    settled = true;
  });
  request.upload.onprogress({ lengthComputable: true, loaded: 10, total: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(progress, [100]);
  assert.equal(settled, false);
  assert.equal(request.timeout, 60000);
  assert.equal(request.sent, true);
  request.responseText = JSON.stringify(galleryResponse());
  request.onload();
  const result = await promise;
  assert.equal(result.photos.length, 1);
  assert.equal(request.onload, null);
  assert.equal(request.upload.onprogress, null);
});
for (const [name, status, text] of [
  ["JSON inválido", 201, "{"],
  ["código inesperado", 200, JSON.stringify(galleryResponse())],
  ["galería vacía", 201, '{"photos":[],"primaryImage":null}'],
  ["campo no autorizado", 201, JSON.stringify({ ...galleryResponse(), privateValue: "synthetic" })],
  ["error controlado", 503, '{"error":"No disponible"}'],
]) {
  test(`cliente: ${name} no confirma la subida`, async () => {
    const request = xhrFixture();
    request.status = status;
    request.responseText = text;
    const promise = uploadProductPhoto(
      request,
      `/api/admin/products/${parent}/photos`,
      new File(["synthetic"], "example.png", { type: "image/png" }),
      () => {},
    );
    request.onload();
    await assert.rejects(promise);
    assert.equal(request.onload, null);
  });
}
for (const event of ["onabort", "ontimeout", "onerror"]) {
  test(`cliente: ${event} permite recuperar sin informar éxito`, async () => {
    const request = xhrFixture();
    const promise = uploadProductPhoto(
      request,
      `/api/admin/products/${parent}/photos`,
      new File(["synthetic"], "example.png", { type: "image/png" }),
      () => {},
    );
    request[event]();
    await assert.rejects(promise);
    assert.equal(request.onload, null);
  });
}
