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
import { shopPost, ShopRequestError } from "../../src/lib/shop-client.ts";
import { catalogPageInput, catalogPageLink } from "../../src/lib/shop-catalog.ts";
import { CommerceRepository } from "../../src/repositories/commerce.ts";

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

test("Catálogo: acota los parámetros de URL y conserva valores canónicos en el formulario", () => {
  const input = catalogPageInput({
    q: "x".repeat(101),
    marca: "y".repeat(101),
    categoria: "z".repeat(101),
    orden: "incorrecto",
    pagina: "1e3",
    ofertas: ["1", "0"],
    disponibles: "1",
  });
  assert.equal(input.search.length, 100);
  assert.equal(input.brand.length, 100);
  assert.equal(input.category.length, 100);
  assert.equal(input.sort, "relevance");
  assert.equal(input.page, 1);
  assert.equal(input.offers, false);
  assert.equal(input.availableOnly, true);
  for (const pagina of ["0", "-1", "10001", "Infinity", "1.5", ["2", "3"]]) {
    assert.equal(catalogPageInput({ pagina }).page, 1);
  }
  assert.equal(catalogPageInput({ pagina: "44" }).page, 44);
  assert.equal(catalogPageInput({ q: ["a", "b"] }).search, "");
});

test("Catálogo: siguiente y anterior conservan búsqueda, filtros y orden sin inyectar parámetros", () => {
  const input = catalogPageInput({
    q: "perfume & marca=ajena",
    marca: "esika",
    categoria: "perfumes",
    orden: "price_asc",
    ofertas: "1",
    disponibles: "1",
  });
  const url = new URL(catalogPageLink(input, 2), "https://shop.example.test");
  assert.equal(url.pathname, "/catalogo");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: input.search,
    categoria: "perfumes",
    marca: "esika",
    orden: "price_asc",
    ofertas: "1",
    disponibles: "1",
    pagina: "2",
  });
});

function catalogFixture(empty = false) {
  const calls = [];
  let releases = 0;
  const product = {
    id: "10000000-0000-4000-8000-000000000001",
    name: "Perfume sintético",
    slug: "perfume-sintetico",
    description: "Solo ensayo",
    isFeatured: false,
    brand: null,
    category: { id: "20000000-0000-4000-8000-000000000001", name: "Perfumes", slug: "perfumes" },
    primaryImage: { url: "https://images.example.test/synthetic.webp", alt: "Imagen sintética" },
    variants: [
      {
        id: "30000000-0000-4000-8000-000000000001",
        sku: "SYNTHETIC-1",
        label: "50 ml",
        regularPriceCents: "10000",
        availabilityMode: "stock",
        available: 12,
      },
    ],
  };
  const client = {
    async query(sql, values) {
      calls.push({ sql, values: structuredClone(values) });
      if (sql.startsWith("SELECT jsonb_build_object")) {
        return { rows: empty || values[5] >= 1050 ? [] : [{ product, total: 1050 }] };
      }
      return { rows: [] };
    },
    release() {
      releases++;
    },
  };
  return {
    repo: new CommerceRepository({ connect: async () => client }),
    calls,
    releases: () => releases,
  };
}

test("Catálogo: una página fuera de rango vuelve a la primera con el total y los mismos filtros", async () => {
  const f = catalogFixture();
  const result = await f.repo.catalog({
    page: 9999,
    search: "consulta sintética",
    category: "perfumes",
    brand: "esika",
    sort: "price_desc",
    availableOnly: true,
  });
  assert.equal(result.total, 1050);
  assert.equal(result.page, 1);
  assert.equal(result.products.length, 1);
  const selects = f.calls.filter((c) => c.sql.startsWith("SELECT jsonb_build_object"));
  assert.equal(selects.length, 2);
  assert.equal(selects[0].sql, selects[1].sql);
  assert.equal(selects[0].sql.includes("consulta sintética"), false);
  assert.deepEqual(
    selects[0].values.filter((_, i) => i !== 5),
    selects[1].values.filter((_, i) => i !== 5),
  );
  assert.equal(selects[1].values[5], 0);
  assert.equal(f.releases(), 1);
  assert(!JSON.stringify(result.products).includes("acquisitionCost"));
});

test("Catálogo: una página válida no repite consultas; un filtro vacío no entra en un bucle", async () => {
  const f = catalogFixture();
  assert.equal((await f.repo.catalog({ page: 2 })).page, 2);
  assert.equal(f.calls.filter((c) => c.sql.startsWith("SELECT jsonb_build_object")).length, 1);
  const empty = catalogFixture(true);
  const result = await empty.repo.catalog({ page: 9999 });
  assert.equal(result.total, 0);
  assert.equal(result.page, 1);
  assert.deepEqual(result.products, []);
  assert.equal(empty.calls.filter((c) => c.sql.startsWith("SELECT jsonb_build_object")).length, 2);
});

test("Cliente comercial: respuestas válidas conservan la política de origen y la cancelación", async (t) => {
  let request;
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    request = { url, ...options };
    return Response.json([]);
  });
  assert.deepEqual(await shopPost("cart", [], controller.signal), []);
  assert.equal(request.url, "/api/shop/cart");
  assert.equal(request.credentials, "same-origin");
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
  assert.notEqual(request.signal, controller.signal);
  controller.abort();
  assert.equal(request.signal.aborted, true);
});

test("Cliente comercial: el timeout sigue activo cuando el llamador aporta su propia señal", async (t) => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, 30000);
    return timeout.signal;
  });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    timeout.abort();
    options.signal.throwIfAborted();
  });
  await assert.rejects(
    shopPost("quote", {}, new AbortController().signal),
    (error) =>
      error instanceof ShopRequestError &&
      error.status === 0 &&
      error.message.includes("tardó demasiado"),
  );
});

test("Cliente comercial: JSON inválido, HTML, esquema incorrecto y fallos de red son resultados inciertos", async (t) => {
  for (const result of [
    () => new Response("<html>synthetic upstream failure</html>", { status: 502 }),
    () => Response.json({ wrong: true }),
    () => {
      throw new Error("synthetic internal network detail");
    },
  ]) {
    const fetchMock = t.mock.method(globalThis, "fetch", async () => result());
    await assert.rejects(shopPost("checkout", {}), (error) => {
      assert(error instanceof ShopRequestError);
      assert.equal(error.status, 0);
      assert(!error.message.includes("synthetic"));
      assert(!error.message.includes("Zod"));
      assert(error.message.includes("última solicitud"));
      return true;
    });
    fetchMock.mock.restore();
  }
});

test("Cliente comercial: conserva rechazos controlados, sin convertirlos en éxito", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "Revisa la disponibilidad" }, { status: 409 }),
  );
  await assert.rejects(
    shopPost("checkout", {}),
    (error) =>
      error instanceof ShopRequestError &&
      error.status === 409 &&
      error.message === "Revisa la disponibilidad",
  );
});

test("Cliente comercial: un error sin cuerpo estructurado no expone detalles ni produce TypeError", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(null, { status: 503 }));
  await assert.rejects(
    shopPost("cart", []),
    (error) =>
      error instanceof ShopRequestError &&
      error.status === 503 &&
      error.message.includes("No se pudo completar"),
  );
});
