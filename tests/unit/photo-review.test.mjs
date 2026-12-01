import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import vm from "node:vm";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { reviewedPhotoPlan } from "../../src/services/catalog/photo-review.ts";
import {
  prepareReviewedBatch,
  applyReviewedBatch,
  verifyAutomatedPhotoManifest,
} from "../../scripts/catalog/apply-photo-review.mjs";
import {
  photoReviewApplication,
  renderPhotoReviewGallery,
} from "../../scripts/catalog/photo-review-gallery.mjs";

const hash = digest("evidencia sintética"),
  otherHash = digest("otra revisión");
function fixture() {
  const row = {
    productId: randomUUID(),
    brand: "esika",
    code: "00001",
    sourceHash: hash,
    revision: hash,
    authentic: false,
    pages: [1, 2],
    photoBlocked: false,
    name: "Artículo sintético",
    category: "perfumes",
    status: "published",
    visibleGeneric: true,
    lowResolution: false,
    primaryUrl: null,
    issue: null,
    review: "not_visually_verified",
    specifications: { kind: "individual", variant: null },
    proposedCrop: null,
  };
  const decision = {
    productId: row.productId,
    brand: row.brand,
    code: row.code,
    sourceHash: hash,
    revision: hash,
    outcome: "approved",
    page: 1,
    identityPage: 1,
    originalSha256: hash,
    reviewedAt: "2026-11-30T18:00:00.000Z",
    crop: [10, 20, 200, 300],
    note: "Identidad y envase completos comprobados en fuente sintética.",
    checks: {
      identity: true,
      presentation: true,
      variant: true,
      completeSet: true,
      crossPage: false,
    },
    examinedPages: [],
  };
  const context = {
    baseManifestSha256: hash,
    datasetSha256: hash,
    results: [row],
    pageIndex: [1, 2, 3].map((page) => ({
      brand: "esika",
      page,
      originalSha256: hash,
      width: 865,
      height: 1057,
    })),
    byBrand: [{ brand: "esika", total: 1, authentic: 0, missing: 1, lowResolution: 0 }],
  };
  const document = {
    schemaVersion: 1,
    campaign: "2026-18",
    projectRef: "emdbwbiybqbotwdtlula",
    baseManifestSha256: hash,
    datasetSha256: hash,
    decisions: [decision],
  };
  return { row, decision, context, document };
}
test("revisión: conserva ceros y vincula la aprobación a producto, evidencia y página", () => {
  const f = fixture(),
    r = reviewedPhotoPlan(f.document, f.context);
  assert.equal(r.plan.entries[0].code, "00001");
  assert.equal(r.reviewSha256, digest(f.document));
  assert.equal(r.approved, 1);
});

function automatedFixture() {
  const f = fixture();
  f.decision.note = "VALIDACIÓN AUTOMATIZADA. Envase y código sintéticos comprobados.";
  f.decision.validation = {
    method: "automated_visual",
    agent: "codex",
    confidence: "high",
    identityEvidence: "Código y presentación sintéticos coinciden en la página original.",
    visualEvidence: "Envase sintético completo, sin otros artículos ni oclusiones.",
    normalizedSha256: hash,
  };
  return f;
}
test("revisión automática: conserva procedencia no humana y huella de píxeles", () => {
  const f = automatedFixture();
  const value = reviewedPhotoPlan(f.document, f.context);
  assert.deepEqual(value.document.decisions[0].validation, f.decision.validation);
  verifyAutomatedPhotoManifest(value.document, {
    photos: [{ productId: f.row.productId, sha256: hash }],
  });
});
test("revisión automática: confianza insuficiente no autoriza una asociación", () => {
  const f = automatedFixture();
  f.decision.validation.confidence = "insufficient";
  assert.throws(() => reviewedPhotoPlan(f.document, f.context), {
    reason: "review_automated_evidence_insufficient",
  });
});
test("revisión automática: exige etiqueta explícita y evidencia suficiente", () => {
  const f = automatedFixture();
  f.decision.note = "Aprobación sin indicar el método de revisión.";
  assert.throws(() => reviewedPhotoPlan(f.document, f.context), {
    reason: "review_automated_label_required",
  });
  f.decision.validation.identityEvidence = "Coincide";
  assert.throws(() => reviewedPhotoPlan(f.document, f.context), {
    reason: "review_format_invalid",
  });
});
test("revisión automática: bloquea píxeles cambiados, productos ajenos y duplicados", () => {
  const f = automatedFixture();
  for (const photos of [
    [{ productId: f.row.productId, sha256: otherHash }],
    [{ productId: randomUUID(), sha256: hash }],
    [
      { productId: f.row.productId, sha256: hash },
      { productId: f.row.productId, sha256: hash },
    ],
  ]) {
    assert.throws(() => verifyAutomatedPhotoManifest(f.document, { photos }), {
      reason: "review_automated_pixels_changed",
    });
  }
});
test("revisión automática: no elude fotografías protegidas ni conflictos documentales", () => {
  for (const [field, reason] of [
    ["authentic", "review_existing_photo_protected"],
    ["photoBlocked", "review_documental_conflict"],
  ]) {
    const f = automatedFixture();
    f.row[field] = true;
    assert.throws(() => reviewedPhotoPlan(f.document, f.context), { reason });
  }
});
test("revisión automática: una modificación de evidencia cambia la identidad del recibo", () => {
  const f = automatedFixture();
  const before = reviewedPhotoPlan(f.document, f.context);
  f.decision.validation.normalizedSha256 = otherHash;
  const after = reviewedPhotoPlan(f.document, f.context);
  assert.notEqual(before.reviewSha256, after.reviewSha256);
});
for (const [name, mutate, reason] of [
  [
    "proyecto ajeno",
    (f) => {
      f.document.projectRef = "otro";
    },
    "review_format_invalid",
  ],
  [
    "campos adicionales",
    (f) => {
      f.decision.storagePath = "arbitrario";
    },
    "review_format_invalid",
  ],
  [
    "marca ajena",
    (f) => {
      f.decision.brand = "lbel";
    },
    "review_identity_changed",
  ],
  [
    "código ajeno",
    (f) => {
      f.decision.code = "00002";
    },
    "review_identity_changed",
  ],
  [
    "identificador ajeno",
    (f) => {
      f.decision.productId = randomUUID();
    },
    "review_identity_changed",
  ],
  [
    "evidencia alterada",
    (f) => {
      f.decision.sourceHash = otherHash;
    },
    "review_identity_changed",
  ],
  [
    "revisión obsoleta",
    (f) => {
      f.decision.revision = otherHash;
    },
    "review_identity_changed",
  ],
  [
    "imagen existente",
    (f) => {
      f.row.authentic = true;
    },
    "review_existing_photo_protected",
  ],
  [
    "incidencia documental",
    (f) => {
      f.row.photoBlocked = true;
    },
    "review_documental_conflict",
  ],
  [
    "huella de página alterada",
    (f) => {
      f.decision.originalSha256 = otherHash;
    },
    "review_source_invalid",
  ],
  [
    "recorte fuera de página",
    (f) => {
      f.decision.crop = [800, 0, 200, 100];
    },
    "review_crop_invalid",
  ],
  [
    "máscara fuera del recorte",
    (f) => {
      f.decision.polygon = [
        [0, 0],
        [300, 0],
        [0, 300],
      ];
    },
    "review_crop_invalid",
  ],
  [
    "duplicados",
    (f) => {
      f.document.decisions.push({ ...f.decision });
    },
    "review_duplicate_product",
  ],
  [
    "set sin comprobar componentes",
    (f) => {
      f.row.specifications.kind = "set";
      f.decision.checks.completeSet = false;
    },
    "review_confirmation_required",
  ],
  [
    "tono sin comprobar",
    (f) => {
      f.decision.checks.variant = false;
    },
    "review_confirmation_required",
  ],
  [
    "otra página sin justificar",
    (f) => {
      f.decision.page = 3;
    },
    "review_confirmation_required",
  ],
  [
    "rechazo sin motivo",
    (f) => {
      f.decision.outcome = "rejected";
      f.decision.note = "";
    },
    "review_format_invalid",
  ],
]) {
  test(`revisión: bloquea ${name}`, () => {
    const f = fixture();
    mutate(f);
    assert.throws(
      () => reviewedPhotoPlan(f.document, f.context),
      (e) => e.reason === reason,
    );
  });
}
test("revisión: cambios en otros artículos no invalidan las referencias intactas", () => {
  const f = fixture();
  f.context.datasetSha256 = otherHash;
  assert.equal(reviewedPhotoPlan(f.document, f.context).approved, 1);
});
test("otra página exige confirmación explícita y conserva referencia de identidad", () => {
  const f = fixture();
  f.decision.page = 3;
  f.decision.checks.crossPage = true;
  assert.equal(reviewedPhotoPlan(f.document, f.context).plan.entries[0].identityPage, 1);
});
test("fuente externa: solo se clasifica tras revisar todas las páginas documentadas", () => {
  const f = fixture();
  f.decision.outcome = "external_required";
  f.decision.crop = null;
  assert.throws(
    () => reviewedPhotoPlan(f.document, f.context),
    (e) => e.reason === "review_sources_not_examined",
  );
  f.decision.examinedPages = [1, 2];
  const r = reviewedPhotoPlan(f.document, f.context);
  assert.equal(r.approved, 0);
  assert.equal(r.plan, null);
});
test("lotes: un máximo de 25 aprobaciones limita ejecución y recuperación", () => {
  const f = fixture();
  for (let i = 2; i <= 26; i++) {
    const id = randomUUID(),
      code = String(i).padStart(5, "0");
    f.context.results.push({ ...f.row, productId: id, code });
    f.document.decisions.push({ ...f.decision, productId: id, code });
  }
  assert.throws(
    () => reviewedPhotoPlan(f.document, f.context),
    (e) => e.reason === "review_batch_too_large",
  );
});
test("preparación y aplicación: reutilizan importador; una repetición conserva identidad y no duplica", async () => {
  const f = fixture(),
    files = new Map(),
    calls = [],
    associations = new Set();
  const save = (k, v) => {
    if (files.has(k)) {
      assert.equal(digest(files.get(k)), digest(v));
    }
    files.set(k, v);
  };
  const dependencies = {
    saveReview: async (h, v) => save(h, v),
    savePlan: async (b, v) => save(b, v),
    saveReceipt: async (b, v) => save("receipt" + b, v),
    prepare: async (b) => {
      calls.push("prepare:" + b);
      return { code: 0, approved: 1, manifestSha256: digest(files.get(b)) };
    },
    apply: async (b, h) => {
      calls.push("apply:" + b);
      const created = !associations.has(h);
      associations.add(h);
      return {
        code: 0,
        created: Number(created),
        reused: Number(!created),
        manifestSha256: h,
        batchNumber: b,
        documentalEvidenceIntact: true,
        pricesVariantsStockIntact: true,
        otherProductsIntact: true,
      };
    },
  };
  const receipt = await prepareReviewedBatch(f.document, f.context, "016", dependencies);
  assert.equal(
    (await applyReviewedBatch(receipt, f.document, files.get("016"), dependencies)).created,
    1,
  );
  assert.equal(
    (await applyReviewedBatch(receipt, f.document, files.get("016"), dependencies)).created,
    0,
  );
  assert.equal(associations.size, 1);
  assert.deepEqual(calls, ["prepare:016", "prepare:016", "apply:016", "prepare:016", "apply:016"]);
  await assert.rejects(() => prepareReviewedBatch(f.document, f.context, "015", dependencies));
  const bad = structuredClone(files.get("016"));
  bad.entries[0].code = "99999";
  await assert.rejects(() => applyReviewedBatch(receipt, f.document, bad, dependencies));
});
test("preparación fallida no intenta Storage ni aplicación; rechazos se conservan sin lote", async () => {
  const f = fixture();
  let applied = false,
    saved = false;
  await assert.rejects(() =>
    prepareReviewedBatch(f.document, f.context, "016", {
      saveReview: async () => {
        saved = true;
      },
      savePlan: async () => {},
      prepare: async () => {
        throw Error("fallo sintético");
      },
      apply: async () => {
        applied = true;
      },
    }),
  );
  assert(saved && !applied);
  f.decision.outcome = "rejected";
  const r = await prepareReviewedBatch(f.document, f.context, "016", {
    saveReview: async () => {},
    savePlan: async () => {
      assert.fail("No debe crear lote");
    },
  });
  assert.equal(r.batchCreated, false);
});
test("galería: escapa HTML y fija CSP sin conexiones, scripts externos o credenciales", () => {
  const f = fixture();
  f.row.name = "</script><img src=x onerror=alert(1)>%%SCRIPT%%";
  const html = renderPhotoReviewGallery(f.context);
  assert(!html.includes(f.row.name));
  assert(html.includes("\\u003c/script\\u003e"));
  assert.equal((html.match(/<script/g) ?? []).length, 2);
  const executable = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  assert(html.includes("sha256-" + createHash("sha256").update(executable).digest("base64")));
  assert(html.includes("connect-src 'none'"));
  assert(!/sb_secret_|BETTER_AUTH_SECRET|DATABASE_URL/.test(html));
});

function browserFixture(report) {
  const nodes = new Map(),
    storage = new Map(),
    downloads = [],
    canvasCalls = [];
  class Element {
    constructor() {
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this.children = [];
      this.events = new Map();
      this.style = {};
      this.textContent = "";
      this.width = 1;
      this.height = 1;
    }
    addEventListener(n, fn) {
      this.events.set(n, fn);
    }
    async emit(n, event = { target: this }) {
      return this.events.get(n)?.(event);
    }
    append(child) {
      this.children.push(child);
      if (!this.value) {
        this.value = child.value;
      }
    }
    replaceChildren() {
      this.children = [];
      this.value = "";
    }
    removeAttribute(name) {
      delete this[name];
    }
    click() {
      downloads.push({ url: this.href, name: this.download });
    }
    getContext() {
      return {
        drawImage: (...a) => canvasCalls.push(a),
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        clip() {},
        moveTo() {},
        lineTo() {},
        strokeRect() {},
      };
    }
    setPointerCapture() {}
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 865, height: 1057 };
    }
  }
  const get = (id) => {
    if (!nodes.has(id)) {
      nodes.set(id, new Element());
    }
    return nodes.get(id);
  };
  get("queue").value = "missing";
  get("zoom").value = "1";
  get("exportStart").value = "1";
  const images = [];
  class SyntheticImage {
    naturalWidth = 865;
    naturalHeight = 1057;
    set src(value) {
      images.push(this);
      this.url = value;
      queueMicrotask(() => this.onload());
    }
  }
  const blobs = new Map();
  vm.runInNewContext(`(${photoReviewApplication.toString()})(report);`, {
    report,
    document: { getElementById: get, createElement: () => new Element() },
    localStorage: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    Image: SyntheticImage,
    Blob,
    Map,
    Set,
    Number,
    JSON,
    URL: {
      createObjectURL: (blob) => {
        const url = "blob:" + blobs.size;
        blobs.set(url, blob);
        return url;
      },
      revokeObjectURL: () => {},
    },
    setTimeout: (fn) => fn(),
    queueMicrotask,
    window: { addEventListener: () => {} },
    fetch: () => assert.fail("No debe abrir conexiones de red"),
  });
  return {
    get,
    storage,
    downloads,
    blobs,
    images,
    canvasCalls,
    flush: () => new Promise((resolve) => queueMicrotask(resolve)),
    async exported() {
      await get("export").emit("click");
      return JSON.parse(await blobs.get(downloads.at(-1).url).text());
    },
  };
}
test("interfaz simulada: prioriza genéricas visibles, filtra y mantiene cola de baja resolución protegida", async () => {
  const f = fixture(),
    ordinary = { ...f.row, productId: randomUUID(), code: "00000", visibleGeneric: false },
    low = {
      ...f.row,
      productId: randomUUID(),
      code: "00003",
      authentic: true,
      lowResolution: true,
      visibleGeneric: false,
    };
  f.context.results = [ordinary, low, f.row];
  const ui = browserFixture(f.context);
  await ui.flush();
  assert.equal(ui.get("items").children[0].value, f.row.productId);
  ui.get("search").value = "00000";
  await ui.get("search").emit("input");
  assert.equal(ui.get("items").children.length, 1);
  ui.get("search").value = "";
  ui.get("queue").value = "low";
  await ui.get("queue").emit("input");
  await ui.flush();
  assert.equal(ui.get("items").children[0].value, low.productId);
  assert(ui.get("approve").disabled);
});
test("interfaz simulada: selecciona recorte, confirma identidad, exporta y valida con el servidor", async () => {
  const f = fixture(),
    ui = browserFixture(f.context);
  await ui.flush();
  for (const [id, value] of Object.entries({ x: 10, y: 20, w: 200, h: 300 })) {
    ui.get(id).value = value;
    await ui.get(id).emit("input");
  }
  ui.get("note").value = f.decision.note;
  await ui.get("approve").emit("click");
  assert.equal(ui.storage.size, 0);
  for (const id of ["identityCheck", "presentationCheck", "variantCheck", "setCheck"]) {
    ui.get(id).checked = true;
  }
  await ui.get("approve").emit("click");
  await ui.flush();
  const exported = await ui.exported();
  assert.equal(reviewedPhotoPlan(exported, f.context).approved, 1);
  assert.deepEqual(exported.decisions[0].crop, [10, 20, 200, 300]);
  assert(ui.canvasCalls.some((c) => c.length === 9));
  assert(
    ui.images.every((i) => i.url.startsWith("../../../../tmp/pdfs/c18-2026-originals/esika/page-")),
  );
});
test("interfaz simulada: rechazo conserva motivo y fuente externa exige revisar todas las páginas", async () => {
  const f = fixture(),
    ui = browserFixture(f.context);
  await ui.flush();
  ui.get("note").value = "El envase no aparece completo en las páginas revisadas.";
  await ui.get("external").emit("click");
  assert.equal(ui.storage.size, 0);
  ui.get("allPages").checked = true;
  await ui.get("external").emit("click");
  await ui.flush();
  const d = await ui.exported();
  assert.equal(d.decisions[0].outcome, "external_required");
  assert.equal(reviewedPhotoPlan(d, f.context).approved, 0);
});

test("interfaz simulada: arrastrar convierte escala visual a píxeles nativos y exige reconfirmar", async () => {
  const f = fixture(),
    ui = browserFixture(f.context);
  await ui.flush();
  ui.get("original").getBoundingClientRect = () => ({ left: 0, top: 0, width: 1730, height: 2114 });
  ui.get("identityCheck").checked = true;
  await ui
    .get("original")
    .emit("pointerdown", { clientX: 200, clientY: 400, pointerId: 1, preventDefault() {} });
  await ui.get("original").emit("pointermove", { clientX: 600, clientY: 1000 });
  await ui.get("original").emit("pointerup");
  assert.equal(ui.get("x").value, 100);
  assert.equal(ui.get("y").value, 200);
  assert.equal(ui.get("w").value, 200);
  assert.equal(ui.get("h").value, 300);
  assert.equal(ui.get("identityCheck").checked, false);
});
test("interfaz simulada: cambiar un recorte no reutiliza la máscara del candidato anterior", async () => {
  const f = fixture();
  f.row.proposedCrop = {
    page: 1,
    crop: [0, 0, 100, 100],
    polygon: [
      [0, 0],
      [100, 0],
      [0, 100],
    ],
  };
  const ui = browserFixture(f.context);
  await ui.flush();
  ui.get("w").value = 200;
  await ui.get("w").emit("input");
  ui.get("note").value = f.decision.note;
  for (const id of ["identityCheck", "presentationCheck", "variantCheck", "setCheck"]) {
    ui.get(id).checked = true;
  }
  await ui.get("approve").emit("click");
  await ui.flush();
  await ui.get("approve").emit("click");
  await ui.flush();
  assert.equal((await ui.exported()).decisions[0].polygon, undefined);
});
test("interfaz simulada: una importación inválida conserva las decisiones anteriores", async () => {
  const f = fixture(),
    ui = browserFixture(f.context);
  await ui.flush();
  ui.get("note").value = "Rechazo sintético del recorte incompleto.";
  await ui.get("reject").emit("click");
  await ui.flush();
  const original = await ui.exported(),
    bad = { ...original, projectRef: "proyecto-ajeno" };
  ui.get("import").files = [{ size: 100, text: async () => JSON.stringify(bad) }];
  await ui.get("import").emit("change");
  assert.deepEqual((await ui.exported()).decisions, original.decisions);
});
