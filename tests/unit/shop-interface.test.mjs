import test from "node:test";
import assert from "node:assert/strict";
import { localDevelopmentOrigin } from "../../scripts/admin/development.mjs";
import { publicShopOrigin } from "../../src/config/shop.ts";
import { rateSubject } from "../../src/services/commerce/http.ts";
import { randomBytes } from "node:crypto";
import { productPhotoUploadLimit } from "../../src/config/photo-limits.ts";
import { photoBody } from "../../src/services/administration/photo-content.ts";
import { prepareCreationPhoto } from "../../src/lib/product-creation-client.ts";
import { cartMatchesReceipt } from "../../src/lib/cart.ts";
import { productStorage } from "../../src/lib/product-storage.ts";

test("Tienda local: el lanzador solo admite orígenes loopback explícitos", () => {
  assert.deepEqual(localDevelopmentOrigin("http://localhost:3002"), {
    hostname: "localhost",
    port: "3002",
  });
  assert.deepEqual(localDevelopmentOrigin("http://127.0.0.1:3001"), {
    hostname: "127.0.0.1",
    port: "3001",
  });
  for (const value of [
    "http://0.0.0.0:3002",
    "http://example.test:3002",
    "http://localhost:80",
    "http://localhost:3002/path",
    "http://localhost:3002?config=other",
    "http://localhost:3002#other",
    "https://localhost:3002",
    "http://localhost:65536",
  ]) {
    assert.throws(() => localDevelopmentOrigin(value));
  }
});
test("Storage: un entorno que desactiva TLS bloquea antes de enviar credenciales", () => {
  const prior = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  let requests = 0;
  try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    assert.throws(() =>
      productStorage({ key: randomBytes(24).toString("hex") }, async () => {
        requests++;
        return Response.json({});
      }),
    );
    assert.equal(requests, 0);
  } finally {
    if (prior === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = prior;
    }
  }
});
test("Carrito: recuperar una respuesta perdida solo limpia los artículos realmente registrados", () => {
  const first = { variantId: "10000000-0000-4000-8000-000000000001", quantity: 1 },
    second = { variantId: "10000000-0000-4000-8000-000000000002", quantity: 2 };
  assert.equal(cartMatchesReceipt([first, second], [second, first]), true);
  assert.equal(cartMatchesReceipt([first], [{ ...first, quantity: 2 }]), false);
  assert.equal(cartMatchesReceipt([first], [second]), false);
  assert.equal(cartMatchesReceipt([first], [first, first]), false);
  assert.equal(cartMatchesReceipt([], []), false);
});
test("Fotografías: el límite productivo se aplica antes de leer o preparar el archivo", async () => {
  assert.equal(productPhotoUploadLimit({ NODE_ENV: "production" }), 4_000_000);
  assert.equal(productPhotoUploadLimit({ NODE_ENV: "development" }), 5_000_000);
  const request = new Request("https://shop.example.test/upload", {
    method: "POST",
    headers: { "content-length": "4000001" },
    body: "synthetic",
  });
  await assert.rejects(
    photoBody(request, productPhotoUploadLimit({ NODE_ENV: "production" })),
    (error) => error.code === "too_large",
  );
  const file = new File([new Uint8Array(4_000_001)], "synthetic.webp", { type: "image/webp" });
  await assert.rejects(prepareCreationPhoto(file, undefined, 4_000_000));
});
test("Metadatos: no convierten una URL con credenciales o ruta en origen público", () => {
  assert.equal(publicShopOrigin({}), undefined);
  assert.equal(
    publicShopOrigin({
      ZUMA_ENVIRONMENT: "production",
      ZUMA_PRODUCTION_ORIGIN: "https://shop.example.test",
    }).origin,
    "https://shop.example.test",
  );
  for (const origin of [
    "http://shop.example.test",
    "https://shop.example.test/path",
    "https://127.0.0.1",
    "https://[::1]",
    "https://localhost",
  ]) {
    assert.throws(() =>
      publicShopOrigin({ ZUMA_ENVIRONMENT: "production", ZUMA_PRODUCTION_ORIGIN: origin }),
    );
  }
});
test("Límite comercial: utiliza solo la cabecera de Vercel y rechaza valores manipulados", () => {
  const before = { NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL },
    key = randomBytes(48).toString("hex");
  try {
    process.env.NODE_ENV = "production";
    process.env.VERCEL = "1";
    const request = (headers) =>
      new Request("https://shop.example.test/api/shop/quote", { headers });
    const first = rateSubject(request({ "x-vercel-forwarded-for": "192.0.2.1" }), key);
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.notEqual(first, rateSubject(request({ "x-vercel-forwarded-for": "192.0.2.2" }), key));
    for (const headers of [
      { "x-forwarded-for": "192.0.2.1" },
      { "x-vercel-forwarded-for": "192.0.2.1, 192.0.2.2" },
      { "x-vercel-forwarded-for": "invalid" },
    ]) {
      assert.throws(() => rateSubject(request(headers), key));
    }
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
});
