import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { adminProductSaveSchema } from "../../src/schemas/admin-catalog.ts";
import {
  saveAdministrativeProduct,
  saveAdministrativeTaxonomy,
  administrativeProductForm,
} from "../../src/services/administration/catalog.ts";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { publicProductSchema } from "../../src/schemas/catalog.ts";
import { readAdminEnvironment } from "../../scripts/admin/development.mjs";
import { developmentAdminEnabled } from "../../src/lib/development-admin.ts";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";
import { configureDevelopment } from "../../scripts/admin/configure-development.mjs";
import { execFileSync, spawnSync } from "node:child_process";

const id = "10000000-0000-4000-8000-000000000001";
const categoryId = "20000000-0000-4000-8000-000000000001";
const variantId = "30000000-0000-4000-8000-000000000001";
function input() {
  return {
    product: {
      name: "Perfume sintético",
      slug: "perfume-sintetico",
      categoryId,
      status: "published",
      primaryImage: {
        url: "https://images.example.invalid/product.webp",
        alt: "Muestra de prueba",
      },
    },
    variants: [
      {
        sku: "SYN-1",
        label: "50 ml",
        acquisitionCostCents: "4400",
        regularPriceCents: "12990",
        availabilityMode: "on_request",
        isActive: true,
      },
    ],
  };
}
function access() {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () => ({
      user: { id: "synthetic-admin" },
      session: {
        id: "synthetic-session",
        userId: "synthetic-admin",
        createdAt: new Date(now - 1000),
        expiresAt: new Date(+now + 60000),
      },
    }),
    readBinding: async () => ({ userId: "synthetic-admin", enabled: true }),
  };
}
function fixture({ auditFails = false, authorized = true } = {}) {
  const calls = [],
    releases = [];
  let connects = 0,
    product,
    variant;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) {
        return { command: text, rows: [] };
      }
      if (text.includes("FOR SHARE OF s")) {
        return { rows: authorized ? [{ allowed: true }] : [] };
      }
      if (text.startsWith("INSERT INTO zuma.products")) {
        product = {
          id,
          ...input().product,
          brandId: null,
          description: "",
          isFeatured: false,
          status: "draft",
          primaryImage: values[8] ? { url: values[8], alt: values[9] } : null,
        };
        return { rows: [product] };
      }
      if (text.startsWith("SELECT id, brand_id")) {
        return { rows: product ? [product] : [] };
      }
      if (text.startsWith("SELECT count(*)")) {
        return { rows: [{ count: 0 }] };
      }
      if (text.startsWith("INSERT INTO zuma.product_variants")) {
        variant = { id: variantId, productId: id, ...input().variants[0] };
        return { rows: [variant] };
      }
      if (text.includes("AS valid")) {
        return { rows: [{ valid: true }] };
      }
      if (text.startsWith("UPDATE zuma.products")) {
        product = {
          ...product,
          status: values[6],
          primaryImage: values[8] ? { url: values[8], alt: values[9] } : null,
        };
        return { rows: [product] };
      }
      if (text.startsWith("INSERT INTO zuma.admin_audit_events")) {
        if (auditFails) {
          throw new Error("Fallo sintético");
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release(value) {
      releases.push(value);
    },
  };
  return {
    calls,
    releases,
    client,
    pool: {
      connect: async () => {
        connects++;
        return client;
      },
    },
    get connects() {
      return connects;
    },
  };
}

function editingFixture({
  primaryImage = input().product.primaryImage,
  status = "published",
} = {}) {
  const f = fixture();
  const query = f.client.query.bind(f.client);
  const record = { ...adminProductSaveSchema.parse(input()).product, id, primaryImage, status };
  const existing = {
    ...record,
    brand: null,
    category: {
      id: categoryId,
      name: "Categoría sintética",
      slug: "categoria-sintetica",
      isActive: true,
    },
    variants: [{ ...input().variants[0], id: variantId, productId: id }],
  };
  f.client.query = async (text, values) => {
    if (text.startsWith('SELECT p.id,p.brand_id AS "brandId"')) {
      f.calls.push({ text, values });
      return { rows: [existing] };
    }
    if (text.startsWith('SELECT product_id AS "productId"')) {
      f.calls.push({ text, values });
      return { rows: [{ productId: id }] };
    }
    if (text.startsWith("SELECT id, brand_id")) {
      f.calls.push({ text, values });
      return { rows: [record] };
    }
    if (text.startsWith("UPDATE zuma.products")) {
      f.calls.push({ text, values });
      return {
        rows: [
          {
            ...record,
            status: values[6],
            primaryImage: values[8] ? { url: values[8], alt: values[9] } : null,
          },
        ],
      };
    }
    if (text.startsWith("UPDATE zuma.product_variants")) {
      f.calls.push({ text, values });
      return { rows: [existing.variants[0]] };
    }
    return query(text, values);
  };
  return f;
}

test("galería única: producto nuevo como borrador sin fotografía", async () => {
  const f = fixture(),
    value = input();
  value.product.status = "draft";
  value.product.primaryImage = null;
  await saveAdministrativeProduct(f.pool, access(), value, true);
  const writes = f.calls.filter((c) => /^(INSERT INTO|UPDATE) zuma\.products/.test(c.text));
  assert.ok(writes.length > 0 && writes.every((c) => c.values[8] === null && c.values[9] === null));
  assert.equal(f.calls.at(-1).text, "COMMIT");
  assert.ok(!f.calls.some((c) => /^(INSERT|UPDATE|DELETE).*product_photos/.test(c.text)));
});

test("galería única: producto nuevo no se publica sin fotografía", async () => {
  const f = fixture(),
    value = input();
  value.product.primaryImage = null;
  await assert.rejects(saveAdministrativeProduct(f.pool, access(), value, true));
  assert.equal(f.connects, 0);
});

const galleryReference = {
  url:
    "https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/products/" +
    id +
    "/40000000-0000-4000-8000-000000000001.webp",
  alt: "Principal sintética de galería",
};
for (const [name, current] of [
  ["HTTPS anterior", input().product.primaryImage],
  ["Storage", galleryReference],
  ["sin fotografía", null],
]) {
  for (const photosEnabled of [false, true]) {
    test("galería única: guardar conserva " + name + " con galería " + photosEnabled, async () => {
      const f = editingFixture({ primaryImage: current, status: "draft" }),
        value = input();
      value.id = id;
      value.variants[0].id = variantId;
      value.product.status = "draft";
      value.product.primaryImage = current ? null : galleryReference;
      await saveAdministrativeProduct(f.pool, access(), value, photosEnabled);
      const writes = f.calls.filter((c) => c.text.startsWith("UPDATE zuma.products"));
      assert.ok(writes.length > 0);
      for (const c of writes) {
        assert.equal(c.values[8], current?.url ?? null);
        assert.equal(c.values[9], current?.alt ?? null);
      }
      assert.equal(f.calls.at(-1).text, "COMMIT");
      assert.ok(!f.calls.some((c) => c.text.startsWith("DELETE")));
    });
  }
}

test("galería única: una referencia obsoleta no reemplaza la principal actual al publicar", async () => {
  const f = editingFixture({ primaryImage: galleryReference }),
    value = input();
  value.id = id;
  value.variants[0].id = variantId;
  await saveAdministrativeProduct(f.pool, access(), value, true);
  const c = f.calls.filter((c) => c.text.startsWith("UPDATE zuma.products")).at(-1);
  assert.equal(c.values[6], "published");
  assert.equal(c.values[8], galleryReference.url);
  assert.equal(c.values[9], galleryReference.alt);
});

test("galería única: fotografía eliminada no se restaura desde un formulario obsoleto", async () => {
  const f = editingFixture({ primaryImage: null, status: "draft" }),
    value = input();
  value.id = id;
  value.variants[0].id = variantId;
  value.product.primaryImage = galleryReference; // El navegador aún conserva una copia anterior.
  await assert.rejects(
    saveAdministrativeProduct(f.pool, access(), value, true),
    (error) => error.code === "publication_invalid",
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
  assert.ok(!f.calls.some((c) => c.text === "COMMIT"));
  assert.ok(
    f.calls
      .filter((c) => c.text.startsWith("UPDATE zuma.products"))
      .every((c) => c.values[8] === null),
  );
});

for (const image of [input().product.primaryImage, galleryReference]) {
  test(
    "catálogo público conserva la referencia HTTPS " +
      (image === galleryReference ? "Storage" : "anterior"),
    async () => {
      const f = fixture(),
        query = f.client.query.bind(f.client);
      f.client.query = async (sql, values) => {
        if (sql.startsWith("SELECT jsonb_build_object")) {
          f.calls.push({ text: sql, values });
          return {
            rows: [
              {
                product: {
                  id,
                  name: "Producto sintético",
                  slug: "producto-sintetico",
                  description: "",
                  currency: "BOB",
                  isFeatured: false,
                  brand: null,
                  category: { id: categoryId, name: "Sintética", slug: "sintetica" },
                  primaryImage: image,
                  variants: [
                    {
                      id: variantId,
                      sku: "SYN-1",
                      label: "50 ml",
                      regularPriceCents: "12990",
                      availabilityMode: "on_request",
                    },
                  ],
                },
              },
            ],
          };
        }
        if (sql.startsWith("SELECT f.object_key AS key")) {
          return {
            rows:
              image === galleryReference
                ? [
                    {
                      key: "products/" + id + "/40000000-0000-4000-8000-000000000001.webp",
                      alt: image.alt,
                    },
                  ]
                : [],
          };
        }
        return query(sql, values);
      };
      const p = await new CatalogRepository(f.pool, undefined, true).getPublicProductBySlug(
        "producto-sintetico",
      );
      assert.deepEqual(p.primaryImage, image);
      assert.equal(p.images.length, image === galleryReference ? 1 : 0);
      assert.ok(!JSON.stringify(p).includes("acquisitionCost"));
    },
  );
}

for (const mode of ["nuevo", "HTTPS anterior", "Storage", "contrato 4"]) {
  test("formulario renderizado: galería sin edición manual de URL / " + mode, () => {
    // React/ReactDOM y TypeScript ya instalados; sin navegador, red ni dependencias nuevas.
    // El subproceso no usa react-server: renderiza los componentes cliente reales.
    const code = String.raw`
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript"),Module=require("node:module");
globalThis.fetch=async()=>{throw new Error("Red bloqueada en render sintético");};
const load=Module._load;
Module._load=function(name,...args){
 if(name==="next/navigation")return {useRouter:()=>({push(){},refresh(){}})};
 return load.call(this,name,...args);
};
for(const extension of [".ts",".tsx"]){
 require.extensions[extension]=(m,file)=>{
  if(!file.startsWith(path.join(process.cwd(),"src")+path.sep))throw new Error("Módulo fuera de alcance");
  const result=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
  m._compile(result.outputText,file);
 };
}
const React=require("react"),{renderToStaticMarkup}=require("react-dom/server"),{ProductForm}=require("./src/components/admin/product-form.tsx");
const mode=process.argv[1],id="10000000-0000-4000-8000-000000000001",categoryId="20000000-0000-4000-8000-000000000001";
const url=mode==="Storage"?"https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/products/"+id+"/40000000-0000-4000-8000-000000000001.webp":"https://images.example.invalid/existing.webp";
const product=["nuevo","contrato 4"].includes(mode)?undefined:{
 id,name:"Prueba sintética",slug:"prueba-sintetica",description:"",brandId:null,categoryId,status:"draft",isFeatured:false,
 primaryImage:{url,alt:"Fotografía sintética existente"},
 variants:[{id:"30000000-0000-4000-8000-000000000001",sku:"SYN-1",label:"50 ml",acquisitionCostCents:"0",regularPriceCents:"100",availabilityMode:"on_request",isActive:true}]
};
const html=renderToStaticMarkup(React.createElement(ProductForm,{product,brands:[],categories:[{id:categoryId,name:"Sintética",slug:"sintetica",isActive:true}],photosEnabled:true,creationEnabled:mode==="contrato 4"}));
console.log(JSON.stringify({
 noManualImageInputs:!/\bname="(?:imageUrl|imageAlt)"/.test(html)&&!html.includes('type="url"'),
 galleryPresent:html.includes("Fotografías desde tu computadora")||html.includes("Fotografías antes de guardar"),
 saveFirstNotice:html.includes("Guarda primero el producto como borrador"),
 existingImagePreview:html.includes(url),
 filePicker:html.includes('type="file"')
}));
`;
    const result = spawnSync(process.execPath, ["-e", code, mode], {
      cwd: new URL("../../", import.meta.url),
      env: process.env,
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 65536,
      windowsHide: true,
      shell: false,
    });
    assert.equal(result.status, 0, "No se pudo renderizar el formulario sintético");
    const report = JSON.parse(result.stdout);
    assert.equal(report.noManualImageInputs, true);
    assert.equal(report.galleryPresent, true);
    assert.equal(report.saveFirstNotice, mode === "nuevo");
    assert.equal(report.existingImagePreview, !["nuevo", "contrato 4"].includes(mode));
    assert.equal(report.filePicker, mode !== "nuevo");
  });
}

test("galería: formulario desactualizado no reemplaza la principal del servidor", async () => {
  const f = editingFixture(),
    query = f.client.query.bind(f.client);
  const url =
    "https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/products/10000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001.webp";
  f.client.query = async (text, values) => {
    if (text.startsWith("SELECT id FROM zuma.product_photos")) {
      f.calls.push({ text, values });
      return { rows: [{ id: "40000000-0000-4000-8000-000000000001" }] };
    }
    const result = await query(text, values);
    if (text.startsWith('SELECT p.id,p.brand_id AS "brandId"')) {
      return {
        rows: result.rows.map((row) => ({
          ...row,
          primaryImage: { url, alt: "Principal administrada" },
        })),
      };
    }
    return result;
  };
  const value = input();
  value.id = id;
  value.variants[0].id = variantId;
  await saveAdministrativeProduct(f.pool, access(), value, true);
  assert.equal(
    f.calls.filter((call) => call.text.startsWith("UPDATE zuma.products")).at(-1).values[8],
    url,
  );
});

test("galería: no se aceptan referencias manuales a objetos del proyecto no vinculados", async () => {
  for (const host of ["emdbwbiybqbotwdtlula.supabase.co", "EMDBWBIYBQBOTWDTLULA.supabase.co:443"]) {
    const f = fixture(),
      value = input();
    value.product.primaryImage.url = `https://${host}/storage/v1/object/public/zuma-product-images/unregistered.webp`;
    await assert.rejects(saveAdministrativeProduct(f.pool, access(), value, true));
    assert.ok(!f.calls.some((call) => call.text.startsWith("INSERT INTO zuma.products")));
  }
});

test("agregado: guardar producto publicado y variantes confirma una sola transacción con auditoría", async () => {
  const f = fixture();
  const result = await saveAdministrativeProduct(f.pool, access(), input());
  assert.equal(result.id, id);
  assert.equal(f.connects, 1);
  assert.equal(f.releases.length, 1);
  assert.equal(f.calls.filter((call) => call.text === "BEGIN").length, 1);
  assert.equal(f.calls.filter((call) => call.text === "COMMIT").length, 1);
  assert.equal(
    f.calls.filter((call) => call.text.startsWith("INSERT INTO zuma.admin_audit_events")).length,
    2,
  );
  assert.ok(
    f.calls.findIndex((call) => call.text.includes("FOR SHARE OF s")) <
      f.calls.findIndex((call) => call.text.startsWith("INSERT INTO zuma.products")),
  );
  assert.equal(f.calls.at(-1).text, "COMMIT");
});
test("agregado: fallo de auditoría revierte producto y variantes, sin COMMIT", async () => {
  const f = fixture({ auditFails: true });
  await assert.rejects(saveAdministrativeProduct(f.pool, access(), input()));
  assert.ok(f.calls.some((call) => call.text === "ROLLBACK"));
  assert.ok(!f.calls.some((call) => call.text === "COMMIT"));
});

test("agregado: edición y despublicación conservan variantes y una única transacción", async () => {
  for (const status of ["draft", "published", "disabled"]) {
    const f = editingFixture();
    const value = input();
    value.id = id;
    value.product.status = status;
    value.variants[0].id = variantId;
    await saveAdministrativeProduct(f.pool, access(), value);
    assert.equal(f.connects, 1);
    assert.equal(f.calls.filter((call) => call.text === "BEGIN").length, 1);
    assert.equal(f.calls.filter((call) => call.text === "COMMIT").length, 1);
    const final = f.calls.filter((call) => call.text.startsWith("UPDATE zuma.products")).at(-1);
    assert.equal(final.values[6], status);
    assert.ok(f.calls.some((call) => call.text.includes("FOR UPDATE")));
    assert.ok(!f.calls.some((call) => call.text.startsWith("DELETE")));
  }
});

test("agregado: variante ajena u omisión de una variante existente bloquean antes de mutar", async () => {
  for (const foreign of [undefined, "30000000-0000-4000-8000-000000000009"]) {
    const f = editingFixture(),
      value = input();
    value.id = id;
    if (foreign) {
      value.variants[0].id = foreign;
    }
    await assert.rejects(saveAdministrativeProduct(f.pool, access(), value));
    assert.ok(!f.calls.some((call) => /^(INSERT|UPDATE)/.test(call.text)));
    assert.equal(f.calls.at(-1).text, "ROLLBACK");
  }
});

test("clasificaciones: creación y edición auditadas sin transacciones anidadas", async () => {
  for (const kind of ["brands", "categories"]) {
    for (const update of [false, true]) {
      const f = fixture();
      const original = f.client.query.bind(f.client);
      f.client.query = async (text, values) => {
        if (text.startsWith(`INSERT INTO zuma.${kind}`) || text.startsWith(`UPDATE zuma.${kind}`)) {
          f.calls.push({ text, values });
          return {
            rows: [{ id: categoryId, name: "Sintética", slug: "sintetica", isActive: !update }],
          };
        }
        return original(text, values);
      };
      await saveAdministrativeTaxonomy(f.pool, access(), {
        kind,
        ...(update ? { id: categoryId } : {}),
        value: { name: "Sintética", slug: "sintetica", isActive: !update },
      });
      assert.equal(f.connects, 1);
      assert.equal(f.calls.filter((call) => call.text === "COMMIT").length, 1);
      assert.ok(
        f.calls.some((call) => call.text.startsWith("INSERT INTO zuma.admin_audit_events")),
      );
    }
  }
});
test("agregado: identidad revocada entre autorización y transacción impide escrituras", async () => {
  const f = fixture({ authorized: false });
  await assert.rejects(saveAdministrativeProduct(f.pool, access(), input()));
  assert.ok(!f.calls.some((call) => call.text.startsWith("INSERT")));
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
});
test("agregado: sin sesión o sesión antigua no abre conexiones", async () => {
  for (const mode of ["anonymous", "old"]) {
    const f = fixture(),
      authentication = access();
    if (mode === "anonymous") {
      authentication.readSession = async () => null;
    } else {
      const base = await authentication.readSession();
      base.session.createdAt = new Date(Date.now() - 6 * 60000);
      authentication.readSession = async () => base;
    }
    await assert.rejects(saveAdministrativeProduct(f.pool, authentication, input()));
    assert.equal(f.connects, 0);
  }
});
test("agregado: rechaza variantes duplicadas, importes alterados y publicación incompleta", () => {
  const original = input();
  for (const invalid of [
    { ...original, variants: [...original.variants, ...original.variants] },
    { ...original, variants: [] },
    { ...original, product: { ...original.product, primaryImage: null } },
    { ...original, variants: [{ ...original.variants[0], regularPriceCents: "1.25" }] },
    { ...original, variants: [{ ...original.variants[0], id: variantId }] },
    { ...original, actor: "forged" },
  ]) {
    assert.equal(adminProductSaveSchema.safeParse(invalid).success, false);
  }
});

test("fotografía: referencias inválidas, hosts locales e IP no son un almacenamiento público autorizado", () => {
  for (const url of [
    "no-es-una-url",
    "https://localhost/photo.jpg",
    "https://127.0.0.1/photo.jpg",
    "https://[::1]/photo.jpg",
    "https://servidor.local/photo.jpg",
  ]) {
    const value = input();
    value.product.primaryImage.url = url;
    assert.equal(adminProductSaveSchema.safeParse(value).success, false);
  }
});
test("repositorio: búsqueda literal parametrizada y paginación, sin consulta pública de costos", async () => {
  const f = fixture();
  const repository = new CatalogRepository(f.pool);
  await repository.listAdminProducts("%' OR 1=1--", 20);
  const search = f.calls.find((call) => call.text.includes("LIMIT 21"));
  assert.deepEqual(search.values, ["%' OR 1=1--", 20]);
  assert.ok(!search.text.includes("OR 1=1--"));
  await repository.listPublicProducts();
  await repository.getPublicProductBySlug("perfume-sintetico");
  const queries = f.calls.filter((call) => call.text.startsWith("SELECT jsonb_build_object"));
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.ok(!/acquisition_cost|acquisitionCost/.test(query.text));
    assert.ok(query.text.includes("p.status='published'") && query.text.includes("v.is_active"));
  }
});
test("público: el contrato rechaza campos privados incluso si el SQL los devolviera", () => {
  const value = {
    id,
    name: "Prueba",
    slug: "prueba",
    description: "",
    currency: "BOB",
    isFeatured: false,
    brand: null,
    category: { id: categoryId, name: "Prueba", slug: "prueba" },
    primaryImage: input().product.primaryImage,
    variants: [
      {
        id: variantId,
        sku: "SYN-1",
        label: "50 ml",
        regularPriceCents: "12990",
        availabilityMode: "on_request",
      },
    ],
  };
  assert.equal(publicProductSchema.safeParse(value).success, true);
  assert.equal(
    publicProductSchema.safeParse({ ...value, acquisitionCostCents: "4400" }).success,
    false,
  );
  assert.equal(
    publicProductSchema.safeParse({
      ...value,
      variants: [{ ...value.variants[0], acquisitionCostCents: "4400" }],
    }).success,
    false,
  );
  const source = {
    ...adminProductSaveSchema.parse(input()).product,
    id,
    brand: null,
    category: { id: categoryId, name: "Sintética", slug: "sintetica", isActive: true },
    variants: [{ ...input().variants[0], id: variantId, productId: id }],
    internalOnly: "campo-no-autorizado",
  };
  const form = administrativeProductForm(source);
  assert.equal(form.variants[0].acquisitionCostCents, "4400");
  assert.ok(
    !Object.hasOwn(form, "category") &&
      !Object.hasOwn(form, "brand") &&
      !Object.hasOwn(form, "internalOnly"),
  );
  assert.ok(!Object.hasOwn(form.variants[0], "productId"));
});
test("clasificación: actor del cliente o tipo SQL arbitrario no aceptados", async () => {
  const f = fixture();
  await assert.rejects(
    saveAdministrativeTaxonomy(f.pool, access(), {
      kind: "brands; DELETE",
      value: { name: "Prueba", slug: "prueba" },
    }),
  );
  assert.equal(f.connects, 0);
});
test("configuración: administración cerrada en producción/Vercel y sin activación expresa", () => {
  assert.equal(
    developmentAdminEnabled({ NODE_ENV: "development", ZUMA_ADMIN_ENABLED: "true" }),
    true,
  );
  for (const environment of [
    { NODE_ENV: "production", ZUMA_ADMIN_ENABLED: "true" },
    { NODE_ENV: "development" },
    { NODE_ENV: "development", ZUMA_ADMIN_ENABLED: "true", VERCEL: "1" },
  ]) {
    assert.equal(developmentAdminEnabled(environment), false);
  }
});
test("configuración local: lectura aislada, variables administrativas y enlaces rechazados", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "zuma-admin-config-tests-"));
  const target = path.join(directory, ".env.zuma-admin.local");
  const values = [
    "ZUMA_DEV_PROJECT_REF=emdbwbiybqbotwdtlula",
    "ZUMA_DEV_RUNTIME_URL=placeholder",
    "ZUMA_DEV_AUTH_ORIGIN=http://localhost:3000",
    "ZUMA_DEV_AUTH_SECRET=placeholder",
  ].join("\n");
  try {
    await writeFile(target, values);
    const actual = await readAdminEnvironment(directory);
    assert.equal(actual.hostname, "localhost");
    assert.equal(actual.port, "3000");
    await writeFile(target, values + "\nDATABASE_URL=placeholder");
    await assert.rejects(readAdminEnvironment(directory));
    await rm(target);
    await symlink(directory, target, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(readAdminEnvironment(directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("configuración offline: crea solo URL runtime y clave nueva, sin leer configuración administrativa", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "zuma-admin-config-tests-"));
  try {
    execFileSync("git", ["init", "--quiet"], { cwd: directory, stdio: "ignore" });
    await writeFile(path.join(directory, ".gitignore"), ".env*\n");
    await (await import("node:fs/promises")).mkdir(path.join(directory, ".secrets"));
    await writeFile(
      path.join(directory, ".secrets", "zuma-development-ca.crt"),
      "Certificado ficticio: no se conecta",
    );
    const runtimeEnvironment = { ZUMA_DEV_RUNTIME_PASSWORD: "placeholder" };
    await writeFile(
      path.join(directory, ".env.zuma-development.runtime.local"),
      Object.entries(runtimeEnvironment)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join("\n") + "\n",
    );
    await configureDevelopment(directory, "aws-synthetic.pooler.supabase.com");
    const result = await readAdminEnvironment(directory);
    const url = new URL(result.values.ZUMA_DEV_RUNTIME_URL);
    assert.equal(decodeURIComponent(url.password), runtimeEnvironment.ZUMA_DEV_RUNTIME_PASSWORD);
    assert.equal(decodeURIComponent(url.username), "zuma_app.emdbwbiybqbotwdtlula");
    assert.equal(url.port, "5432");
    assert.equal(url.pathname, "/postgres");
    assert.equal(result.values.ZUMA_DEV_AUTH_SECRET.length, 64);
    assert.equal(Object.keys(result.values).length, 4);
    await assert.rejects(configureDevelopment(directory, "aws-synthetic.pooler.supabase.com"));
    await assert.rejects(configureDevelopment(directory, "db.original.supabase.co"));
    await assert.rejects(configureDevelopment(directory, "postgresql://example.invalid"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("lector privado: bloquea archivo grande, directorio y salida del directorio autorizado", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "zuma-admin-config-tests-"));
  try {
    await writeFile(path.join(directory, "fixture.txt"), "x".repeat(80));
    assert.equal((await readDevelopmentFile(directory, "fixture.txt", 100)).length, 80);
    await assert.rejects(readDevelopmentFile(directory, "fixture.txt", 20));
    await assert.rejects(readDevelopmentFile(directory, ".", 100));
    await assert.rejects(readDevelopmentFile(directory, "../no-autorizado", 100));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
