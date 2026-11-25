import test, { before } from "node:test";
import assert from "node:assert/strict";

const configured = process.env.ZUMA_PREVIEW_BASE_URL;
if (!configured) {
  throw new Error("Configura ZUMA_PREVIEW_BASE_URL solo para este proceso de pruebas");
}
let base;
try {
  base = new URL(configured);
} catch {
  throw new Error("El destino de pruebas no es una URL válida");
}
if (
  !["http:", "https:"].includes(base.protocol) ||
  (!["127.0.0.1", "localhost"].includes(base.hostname) && base.protocol !== "https:") ||
  !(["127.0.0.1", "localhost"].includes(base.hostname) || base.hostname.endsWith(".vercel.app")) ||
  base.username ||
  base.password ||
  base.search ||
  base.hash ||
  base.pathname !== "/"
) {
  throw new Error("El destino de la vista previa no es válido");
}
async function get(route) {
  const response = await fetch(new URL(route, base), {
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  return { response, html: await response.text() };
}
before(async () => {
  const { response, html } = await get("/");
  assert.ok(
    response.status === 200 && html.includes("compras no habilitadas"),
    "El destino debe ser la vista de demostración",
  );
});
test("HTTP: inicio comercial en español, sin formularios ni costos privados", async () => {
  const { response, html } = await get("/");
  assert.equal(response.status, 200);
  assert.ok(html.includes('lang="es"') && html.includes("colección") && html.includes("quién"));
  assert.ok(!/<form\b|DATABASE_URL|acquisitionCostCents/.test(html));
  assert.ok(html.includes('content="noindex, nofollow"'));
});
test("HTTP: la colección presenta los cuatro conceptos de muestra", async () => {
  const { response, html } = await get("/catalogo");
  assert.equal(response.status, 200);
  for (const name of ["Rosa de seda", "Luz de ámbar", "Beso de vino", "Esencial marfil"]) {
    assert.ok(html.includes(name));
  }
  assert.ok(html.includes("Colección de demostración"));
});
test("HTTP: ficha de producto con presentaciones y precios ilustrativos", async () => {
  const { response, html } = await get("/producto/rosa-de-seda");
  assert.equal(response.status, 200);
  assert.ok(html.includes("30 ml") && html.includes("50 ml") && html.includes("Bs 129,00"));
  assert.ok(html.includes("No se envía una solicitud"));
});
test("HTTP: una selección válida muestra la variante, sin aceptar un importe del navegador", async () => {
  const { response, html } = await get("/solicitud?producto=rosa-de-seda&variante=50-ml&precio=1");
  assert.equal(response.status, 200);
  assert.ok(html.includes("50 ml") && html.includes("Bs 179,00"));
  assert.ok(html.includes("Esto no es un pedido.") && !/<form\b/.test(html));
});
test("HTTP: selección incompleta o desconocida no crea una solicitud", async () => {
  for (const route of ["/solicitud", "/solicitud?producto=desconocido&variante=constructor"]) {
    const { response, html } = await get(route);
    assert.equal(response.status, 200);
    assert.ok(html.includes("Tu inspiración empieza en la colección."));
    assert.ok(html.includes("No se ha registrado ninguna solicitud"));
  }
});
test("HTTP: ruta inexistente devuelve una página 404 controlada", async () => {
  const { response, html } = await get("/ruta-inexistente-de-prueba");
  assert.equal(response.status, 404);
  assert.ok(html.includes("no está aquí"));
});
test("HTTP: ilustraciones locales disponibles sin servicios externos", async () => {
  for (const name of ["ritual", "perfume", "serum", "lipstick", "bag"]) {
    const { response, html } = await get(`/demo/${name}.svg`);
    assert.equal(response.status, 200);
    assert.ok(
      response.headers.get("content-type")?.includes("image/svg+xml") && html.startsWith("<svg"),
    );
  }
});
