import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const shell = readFileSync(new URL("./photo-review-shell.html", import.meta.url), "utf8").replace(
  /\r\n?/g,
  "\n",
);

/** Galería offline: no tiene endpoints de escritura, claves ni acceso a PostgreSQL. */
export function photoReviewApplication(report) {
  const $ = (id) => document.getElementById(id),
    records = report.results.filter((r) => !r.authentic || r.lowResolution),
    key = "zuma-photo-review:" + report.baseManifestSha256;
  let decisions = new Map(),
    selected = null,
    original = null,
    polygon = null,
    pointer = null,
    loadedPage = null,
    dirty = false,
    loadSequence = 0;
  const feedback = (message) => {
    $("feedback").textContent = message;
  };
  function documentValue() {
    return {
      schemaVersion: 1,
      campaign: "2026-18",
      projectRef: "emdbwbiybqbotwdtlula",
      baseManifestSha256: report.baseManifestSha256,
      datasetSha256: report.datasetSha256,
      decisions: [...decisions.values()].sort((a, b) => a.productId.localeCompare(b.productId)),
    };
  }
  function importDecisions(value) {
    if (
      value?.schemaVersion !== 1 ||
      value.projectRef !== "emdbwbiybqbotwdtlula" ||
      value.campaign !== "2026-18" ||
      !/^[a-f0-9]{64}$/.test(value.datasetSha256) ||
      value.baseManifestSha256 !== report.baseManifestSha256 ||
      !Array.isArray(value.decisions) ||
      value.decisions.length > 1077
    ) {
      throw new Error("El archivo pertenece a otra revisión o destino.");
    }
    const next = new Map(),
      seen = new Set();
    let stale = 0;
    for (const d of value.decisions) {
      const row = report.results.find((r) => r.productId === d.productId);
      if (
        !row ||
        seen.has(d.productId) ||
        row.sourceHash !== d.sourceHash ||
        row.brand !== d.brand ||
        row.code !== d.code ||
        !["approved", "rejected", "external_required"].includes(d.outcome) ||
        typeof d.note !== "string" ||
        d.note.length < 10 ||
        d.note.length > 800 ||
        (d.outcome === "approved" &&
          ((row.authentic && row.revision === d.revision) ||
            row.photoBlocked ||
            !d.crop ||
            !d.checks?.identity ||
            !d.checks?.presentation ||
            !d.checks?.variant ||
            !d.checks?.completeSet))
      ) {
        throw new Error("El archivo contiene una decisión inválida; no se cargó ninguna.");
      }
      seen.add(d.productId);
      if (row.revision !== d.revision || (row.authentic && d.outcome === "approved")) {
        stale++;
        continue;
      }
      next.set(d.productId, d);
    }
    decisions = next;
    return stale;
  }
  function remember() {
    dirty = true;
    try {
      localStorage.setItem(key, JSON.stringify(documentValue()));
    } catch {
      /* Exportar sigue disponible sin almacenamiento del navegador. */
    }
    $("saved").textContent =
      "Hay decisiones sin exportar. Descarga el JSON para conservar la evidencia.";
  }
  function filtered() {
    const query = $("search").value.toLowerCase().trim(),
      page = Number($("pageFilter").value),
      queue = $("queue").value;
    return records
      .filter(
        (r) =>
          (!$("brand").value || r.brand === $("brand").value) &&
          (!$("category").value || r.category === $("category").value) &&
          (!query ||
            [r.code, r.name, r.specifications.variant ?? ""]
              .join(" ")
              .toLowerCase()
              .includes(query)) &&
          (!page || r.pages.includes(page)) &&
          (queue === "all" ||
            (queue === "missing" && !r.authentic) ||
            (queue === "low" && r.lowResolution) ||
            (queue === "priority" && r.visibleGeneric) ||
            (queue === "approved" && decisions.get(r.productId)?.outcome === "approved") ||
            (queue === "external" &&
              (decisions.get(r.productId)?.outcome === "external_required" ||
                (!decisions.has(r.productId) && r.sourceAssessment))) ||
            (queue === "rejected" &&
              (decisions.get(r.productId)?.outcome === "rejected" ||
                r.review === "rejected_crop"))),
      )
      .sort(
        (a, b) =>
          Number(b.visibleGeneric) - Number(a.visibleGeneric) ||
          a.brand.localeCompare(b.brand) ||
          a.code.localeCompare(b.code),
      );
  }
  function progress() {
    $("progress").replaceChildren();
    for (const b of report.byBrand) {
      const block = document.createElement("div"),
        bar = document.createElement("progress");
      bar.max = b.total;
      bar.value = b.authentic;
      block.textContent = `${b.brand}: ${b.authentic}/${b.total} con foto · ${b.missing} pendientes · ${b.lowResolution} pequeñas · ${[...decisions.values()].filter((d) => d.brand === b.brand).length} decisiones locales `;
      block.append(bar);
      $("progress").append(block);
    }
    $("decisionCount").textContent =
      `${decisions.size} decisiones · ${[...decisions.values()].filter((d) => d.outcome === "approved").length} aprobadas pendientes de asociación. Ninguna se ha subido desde esta galería.`;
  }
  function list(keep = true) {
    const rows = filtered(),
      old = selected?.productId;
    $("items").replaceChildren();
    for (const r of rows) {
      const option = document.createElement("option");
      option.value = r.productId;
      option.textContent = `${r.visibleGeneric ? "★ " : ""}${r.brand} ${r.code} · ${r.name}${r.specifications.variant ? " · " + r.specifications.variant : ""} · ${decisions.get(r.productId)?.outcome ?? "sin decisión"}`;
      $("items").append(option);
    }
    $("filteredCount").textContent = `${rows.length} referencias en esta cola`;
    const next = rows.find((r) => keep && r.productId === old) ?? rows[0];
    $("workspace").hidden = !next;
    if (next) {
      $("items").value = next.productId;
      show(next);
    } else {
      selected = null;
      loadSequence++;
    }
    progress();
  }
  function currentCrop() {
    return ["x", "y", "w", "h"].map((id) => Number($(id).value));
  }
  function invalidateChecks() {
    for (const id of [
      "identityCheck",
      "presentationCheck",
      "variantCheck",
      "setCheck",
      "crossCheck",
    ]) {
      $(id).checked = false;
    }
  }
  function validCrop(rect = currentCrop()) {
    return (
      original &&
      rect.every(Number.isSafeInteger) &&
      rect[0] >= 0 &&
      rect[1] >= 0 &&
      rect[2] > 0 &&
      rect[3] > 0 &&
      rect[0] + rect[2] <= original.naturalWidth &&
      rect[1] + rect[3] <= original.naturalHeight
    );
  }
  function draw() {
    if (!original) {
      return;
    }
    const page = $("original"),
      ctx = page.getContext("2d"),
      rect = currentCrop(),
      preview = $("candidate"),
      pctx = preview.getContext("2d");
    page.width = original.naturalWidth;
    page.height = original.naturalHeight;
    ctx.drawImage(original, 0, 0);
    preview.width = 1;
    preview.height = 1;
    if (!validCrop(rect)) {
      $("resolution").textContent =
        "Selecciona un recorte válido; no hay candidato aprobado por defecto.";
      return;
    }
    const [x, y, w, h] = rect;
    ctx.strokeStyle = "#b51f63";
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
    preview.width = w;
    preview.height = h;
    pctx.save();
    if (polygon) {
      pctx.beginPath();
      polygon.forEach(([a, b], i) => {
        if (i === 0) {
          pctx.moveTo(a, b);
        } else {
          pctx.lineTo(a, b);
        }
      });
      pctx.closePath();
      pctx.clip();
    }
    pctx.drawImage(original, x, y, w, h, 0, 0, w, h);
    pctx.restore();
    $("resolution").textContent =
      `Recorte nativo ${w} × ${h} px${Math.min(w, h) < 200 ? " · resolución limitada; necesita revisión de calidad" : ""}${polygon ? " · máscara exterior previa conservada" : ""}. La ampliación no crea detalle.`;
    preview.style.width = w * Number($("zoom").value) + "px";
  }
  async function loadPage(pageNumber, crop, mask) {
    const sequence = ++loadSequence,
      row = selected,
      source = report.pageIndex.find((p) => p.brand === row.brand && p.page === pageNumber);
    original = null;
    loadedPage = null;
    polygon = mask ?? null;
    $("candidate").width = 1;
    $("original").width = 1;
    if (!source) {
      feedback("Página de origen no verificada.");
      return;
    }
    const image = new Image();
    image.onload = () => {
      if (sequence !== loadSequence) {
        return;
      }
      if (image.naturalWidth !== source.width || image.naturalHeight !== source.height) {
        feedback("El original no coincide con sus dimensiones verificadas. Se bloqueó el recorte.");
        return;
      }
      original = image;
      loadedPage = source;
      ["x", "y", "w", "h"].forEach((id, i) => {
        $(id).value = crop?.[i] ?? 0;
      });
      $("original").style.width = source.width * Number($("zoom").value) + "px";
      draw();
      feedback(
        "Página cargada. Compara el código, la presentación, el tono y los componentes antes de decidir.",
      );
    };
    image.onerror = () => {
      if (sequence === loadSequence) {
        feedback(
          "No se pudo abrir el JPEG extraído. No repitas el OCR; comprueba la carpeta tmp/pdfs/c18-2026-originals.",
        );
      }
    };
    image.src = `../../../../tmp/pdfs/c18-2026-originals/${row.brand}/page-${String(pageNumber).padStart(3, "0")}.jpeg`;
  }
  function show(row) {
    selected = row;
    const decision = decisions.get(row.productId),
      old = row.proposedCrop;
    $("identity").textContent = `${row.brand} · ${row.code} · ${row.name}`;
    $("details").textContent = JSON.stringify(
      {
        categoría: row.category,
        nombreOperativo: row.operationalName ?? row.name,
        presentación: row.specifications,
        estado: row.status,
        páginas: row.pages,
      },
      null,
      2,
    );
    $("warnings").textContent = [
      row.authentic
        ? "Fotografía existente protegida: esta herramienta solo registra revisión; no la sustituye."
        : "Sin fotografía real. La aprobación local no publica el producto.",
      row.visibleGeneric ? "Prioridad: visible en el catálogo local con imagen genérica." : "",
      row.photoBlocked ? "Bloqueo documental: no se puede aprobar una asociación." : "",
      row.issue ?? "",
      row.sourceAssessment ? "Fuente externa recomendada: " + row.sourceAssessment.reason : "",
    ]
      .filter(Boolean)
      .join(" ");
    $("current").hidden = !row.primaryUrl;
    if (row.primaryUrl) {
      $("current").src = row.primaryUrl;
    } else {
      $("current").removeAttribute("src");
    }
    $("photoPage").replaceChildren();
    $("identityPage").replaceChildren();
    for (const p of report.pageIndex.filter((p) => p.brand === row.brand)) {
      const option = document.createElement("option");
      option.value = p.page;
      option.textContent = `p.${p.page}${row.pages.includes(p.page) ? " · referencia documental" : " · otra página"}`;
      $("photoPage").append(option);
    }
    for (const page of row.pages) {
      const option = document.createElement("option");
      option.value = page;
      option.textContent = "p." + page;
      $("identityPage").append(option);
    }
    const page = decision?.page ?? old?.page ?? row.pages[0];
    $("photoPage").value = page;
    $("identityPage").value = decision?.identityPage ?? old?.identityPage ?? row.pages[0];
    $("note").value = decision?.note ?? "";
    for (const id of [
      "identityCheck",
      "presentationCheck",
      "variantCheck",
      "setCheck",
      "crossCheck",
      "allPages",
    ]) {
      $(id).checked = false;
    }
    if (decision) {
      for (const [id, field] of [
        ["identityCheck", "identity"],
        ["presentationCheck", "presentation"],
        ["variantCheck", "variant"],
        ["setCheck", "completeSet"],
        ["crossCheck", "crossPage"],
      ]) {
        $(id).checked = !!decision.checks?.[field];
      }
      $("allPages").checked = decision.examinedPages?.length === row.pages.length;
    }
    $("approve").disabled = row.authentic || row.photoBlocked;
    $("priorCandidate").disabled = !old;
    loadPage(
      page,
      decision ? decision.crop : old?.crop,
      decision ? decision.polygon : old?.polygon,
    );
  }
  function decide(outcome) {
    if (!selected || !original || !loadedPage) {
      feedback("Carga primero la página original.");
      return;
    }
    const crop = validCrop() ? currentCrop() : null,
      note = $("note").value.trim(),
      checks = {
        identity: $("identityCheck").checked,
        presentation: $("presentationCheck").checked,
        variant: $("variantCheck").checked,
        completeSet: $("setCheck").checked,
        crossPage: $("crossCheck").checked,
      };
    if (note.length < 10 || note.length > 800 || /[\u0000-\u001f\u007f]/.test(note)) {
      feedback("Registra un motivo o evidencia de 10 a 800 caracteres, sin saltos de línea.");
      return;
    }
    if (
      outcome === "approved" &&
      (selected.authentic ||
        selected.photoBlocked ||
        !crop ||
        !checks.identity ||
        !checks.presentation ||
        !checks.variant ||
        !checks.completeSet ||
        (!selected.pages.includes(loadedPage.page) && !checks.crossPage))
    ) {
      feedback(
        "Falta recorte, confirmación de identidad o existe un bloqueo. No se guardó la aprobación.",
      );
      return;
    }
    if (outcome === "external_required" && !$("allPages").checked) {
      feedback(
        "Para declarar insuficiente el PDF, revisa todas las páginas documentadas y confirma la casilla.",
      );
      return;
    }
    decisions.set(selected.productId, {
      productId: selected.productId,
      brand: selected.brand,
      code: selected.code,
      sourceHash: selected.sourceHash,
      revision: selected.revision,
      outcome,
      page: loadedPage.page,
      identityPage: Number($("identityPage").value),
      originalSha256: loadedPage.originalSha256,
      reviewedAt: new Date().toISOString(),
      crop,
      ...(crop && polygon ? { polygon } : {}),
      note,
      checks,
      examinedPages: $("allPages").checked ? [...selected.pages] : [],
    });
    remember();
    list();
    feedback(
      outcome === "approved"
        ? "Aprobación local registrada. Exporta el JSON; todavía no se ha asociado ni subido la imagen."
        : "Decisión y motivo registrados. Exporta el JSON para conservarlos.",
    );
  }
  function move(delta) {
    const rows = filtered(),
      i = rows.findIndex((r) => r.productId === selected?.productId),
      row = rows[i + delta];
    if (row) {
      $("items").value = row.productId;
      show(row);
    }
  }
  const categories = [...new Set(records.map((r) => r.category))].sort();
  for (const c of categories) {
    const o = document.createElement("option");
    o.value = c;
    o.textContent = c;
    $("category").append(o);
  }
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      const stale = importDecisions(JSON.parse(saved));
      $("saved").textContent =
        `Decisiones recuperadas del navegador; ${stale} desactualizadas no incorporadas. Conserva un respaldo JSON.`;
    }
  } catch {
    feedback("No se recuperaron decisiones locales. Puedes importar un JSON exportado.");
  }
  for (const id of ["search", "brand", "category", "pageFilter", "queue"]) {
    $(id).addEventListener("input", () => list());
  }
  $("items").addEventListener("change", () =>
    show(records.find((r) => r.productId === $("items").value)),
  );
  $("previous").addEventListener("click", () => move(-1));
  $("next").addEventListener("click", () => move(1));
  $("photoPage").addEventListener("change", () => {
    invalidateChecks();
    loadPage(Number($("photoPage").value), null, null);
  });
  $("priorCandidate").addEventListener("click", () => {
    invalidateChecks();
    const p = selected.proposedCrop;
    $("photoPage").value = p.page;
    loadPage(p.page, p.crop, p.polygon);
  });
  $("zoom").addEventListener("change", () => {
    if (original) {
      $("original").style.width = original.naturalWidth * Number($("zoom").value) + "px";
      draw();
    }
  });
  for (const id of ["x", "y", "w", "h"]) {
    $(id).addEventListener("input", () => {
      invalidateChecks();
      polygon = null;
      draw();
    });
  }
  const position = (event) => {
    const box = $("original").getBoundingClientRect();
    return [
      Math.max(
        0,
        Math.min(
          original.naturalWidth,
          Math.round(((event.clientX - box.left) * original.naturalWidth) / box.width),
        ),
      ),
      Math.max(
        0,
        Math.min(
          original.naturalHeight,
          Math.round(((event.clientY - box.top) * original.naturalHeight) / box.height),
        ),
      ),
    ];
  };
  $("original").addEventListener("pointerdown", (event) => {
    if (original) {
      invalidateChecks();
      event.preventDefault();
      pointer = position(event);
      $("original").setPointerCapture(event.pointerId);
    }
  });
  $("original").addEventListener("pointermove", (event) => {
    if (pointer && original) {
      const end = position(event),
        rect = [
          Math.min(pointer[0], end[0]),
          Math.min(pointer[1], end[1]),
          Math.abs(end[0] - pointer[0]),
          Math.abs(end[1] - pointer[1]),
        ];
      ["x", "y", "w", "h"].forEach((id, i) => {
        $(id).value = rect[i];
      });
      polygon = null;
      draw();
    }
  });
  $("original").addEventListener("pointerup", () => {
    pointer = null;
  });
  $("original").addEventListener("pointercancel", () => {
    pointer = null;
  });
  for (const [id, outcome] of [
    ["approve", "approved"],
    ["reject", "rejected"],
    ["external", "external_required"],
  ]) {
    $(id).addEventListener("click", () => decide(outcome));
  }
  $("undo").addEventListener("click", () => {
    if (selected) {
      decisions.delete(selected.productId);
      remember();
      list();
      feedback("Decisión local retirada. Los archivos exportados anteriores no se modifican.");
    }
  });
  function download(all) {
    if (!decisions.size) {
      feedback("Todavía no hay decisiones para exportar.");
      return;
    }
    const value = documentValue(),
      approved = value.decisions.filter((d) => d.outcome === "approved"),
      start = Math.max(0, Number($("exportStart").value || 1) - 1);
    if (!all) {
      value.decisions = [
        ...value.decisions.filter((d) => d.outcome !== "approved"),
        ...approved.slice(start, start + 25),
      ];
    }
    if (!value.decisions.length) {
      feedback("El intervalo no contiene decisiones para exportar.");
      return;
    }
    const blob = new Blob([JSON.stringify(value, null, 2) + "\n"], {
        type: "application/json",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "review-decisions-" + report.datasetSha256.slice(0, 12) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    dirty = value.decisions.length !== decisions.size;
    $("saved").textContent =
      "Descarga solicitada. Comprueba el JSON guardado." +
      (dirty
        ? " El lote es parcial: respalda también todas las decisiones."
        : " Copiarlo al directorio de revisión no aplica cambios remotos.");
  }
  $("export").addEventListener("click", () => download(false));
  $("backup").addEventListener("click", () => download(true));
  $("import").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    try {
      if (file.size > 4194304) {
        throw new Error("El archivo supera 4 MiB.");
      }
      const stale = importDecisions(JSON.parse(await file.text()));
      remember();
      list();
      feedback(
        `Decisiones importadas; ${stale} desactualizadas no incorporadas. La herramienta privada volverá a validar identidad, origen y recortes.`,
      );
    } catch {
      feedback("Archivo inválido o de otra revisión. Las decisiones anteriores se conservaron.");
    }
    event.target.value = "";
  });
  window.addEventListener("beforeunload", (event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  list(false);
}

export function renderPhotoReviewGallery(report) {
  const script =
      `(${photoReviewApplication.toString()})(JSON.parse(document.getElementById("review-data").textContent));`.replace(
        /\r\n?/g,
        "\n",
      ),
    executable = /<script>([\s\S]*?)<\/script>/.exec(shell)[1].replace("%%SCRIPT%%", () => script),
    scriptHash = createHash("sha256").update(executable).digest("base64"),
    data = JSON.stringify(report).replace(
      /[<>&\u2028\u2029]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  const values = {
    CSP_HASH: scriptHash,
    REVIEW_DATA: data,
    SCRIPT: script,
    EXISTING_COUNT: String(report.byBrand.reduce((sum, b) => sum + b.authentic, 0)),
    LOW_COUNT: String(report.byBrand.reduce((sum, b) => sum + b.lowResolution, 0)),
  };
  return shell.replace(
    /%%(CSP_HASH|REVIEW_DATA|SCRIPT|EXISTING_COUNT|LOW_COUNT)%%/g,
    (_marker, key) => values[key],
  );
}
