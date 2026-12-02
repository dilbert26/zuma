"use client";

import { useRef, useState } from "react";
import type { UpdatePlanPreview } from "../../services/catalog/update-sheet";
import type { ConfirmedUpdate } from "../../services/catalog/commercial-update";
import { formatBolivianos } from "../../services/pricing/money";

const endpoint = "/api/admin/importados/actualizaciones";
const money = (value: string) => `${formatBolivianos(BigInt(value))} Bs`;
type Receipt = {
  purpose: "catalog_update_batch";
  batchId: string;
  planSha256: string;
  applied: boolean;
  count: number;
  rows: ConfirmedUpdate["rows"];
  history: unknown[];
};
type Recent = {
  batchId: string;
  planSha256: string;
  count: number;
  appliedCount: number;
  confirmedAt: string;
};
function download(value: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CatalogUpdatePreparation({
  brand,
  category,
  q,
}: {
  brand: string;
  category: string;
  q: string;
}) {
  const [text, setText] = useState(""),
    [preview, setPreview] = useState<UpdatePlanPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const lock = useRef(false);
  const batchId = useRef("");
  const [batch, setBatch] = useState<Receipt | null>(null),
    [recent, setRecent] = useState<Recent[]>([]);
  const [identityConfirmed, setIdentityConfirmed] = useState(false),
    [photoConfirmed, setPhotoConfirmed] = useState(false),
    [applyConfirmed, setApplyConfirmed] = useState(false),
    [mustCheck, setMustCheck] = useState(false);
  async function load(file: File | undefined) {
    setPreview(null);
    setConfirmed(false);
    setText("");
    setMessage("");
    setBatch(null);
    batchId.current = "";
    setApplyConfirmed(false);
    setIdentityConfirmed(false);
    setPhotoConfirmed(false);
    if (!file) {
      return;
    }
    if (!file.name.toLowerCase().endsWith(".csv") || file.size > 2000000) {
      setMessage("Selecciona un CSV de hasta 2 MB, con un máximo de 250 filas");
      return;
    }
    try {
      setText(await file.text());
    } catch {
      setMessage("No se pudo leer el archivo local");
    }
  }
  async function send(
    action: "preview" | "confirm" | "proposal" | "apply" | "status" | "history",
    selected?: Recent,
  ) {
    if (lock.current) {
      return;
    }
    const reference = selected ?? batch;
    if ((action === "confirm" || action === "proposal") && (!preview || !confirmed)) {
      return;
    }
    if (action === "apply" && (!reference || !applyConfirmed || mustCheck)) {
      return;
    }
    if (action === "confirm" && !batchId.current) {
      batchId.current = crypto.randomUUID();
    }
    const body =
      action === "preview"
        ? { text }
        : action === "history"
          ? {}
          : action === "confirm"
            ? {
                text,
                expectedSha256: preview!.planSha256,
                batchId: batchId.current,
                confirm: true,
                valuesConfirmed: true,
                identityConfirmed,
                photoConfirmed,
              }
            : action === "proposal"
              ? { text, expectedSha256: preview!.planSha256, confirm: true }
              : {
                  batchId: reference?.batchId ?? batchId.current,
                  expectedSha256: reference?.planSha256 ?? preview?.planSha256,
                  ...(action === "apply" ? { apply: true } : {}),
                };
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${endpoint}?action=${action}`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        if (action === "apply" || (action === "confirm" && response.status >= 500)) {
          setMustCheck(true);
        }
        setMessage(
          response.status === 401
            ? "Inicia sesión nuevamente antes de revisar la propuesta"
            : typeof result.error === "string"
              ? result.error
              : "No se confirmó el resultado. Consulta el lote antes de reintentar",
        );
        return;
      }
      if (action === "proposal") {
        if (result.applied !== false || result.purpose !== "proposal_only") {
          throw new Error();
        }
        download(result, "zuma-propuesta-comercial-revisada.json");
        setMessage(
          "Propuesta descargada. No se aplicaron cambios ni se aprobaron datos para producción",
        );
      } else if (action === "preview") {
        setPreview(result);
        setConfirmed(false);
        setBatch(null);
        batchId.current = "";
        setApplyConfirmed(false);
        setIdentityConfirmed(false);
        setPhotoConfirmed(false);
        setMustCheck(false);
      } else if (action === "history") {
        if (!Array.isArray(result.batches)) {
          throw new Error();
        }
        setRecent(result.batches);
      } else {
        if (result.purpose !== "catalog_update_batch") {
          throw new Error();
        }
        setBatch(result);
        setMustCheck(false);
        setApplyConfirmed(false);
        if (action === "status") {
          setPreview(null);
        }
        setMessage(
          result.applied
            ? "Lote aplicado completo. No se habilitaron ventas ni se cambiaron fotos o SKU"
            : "Lote confirmado y respaldado; todavía no aplicado. Revisa y descarga el respaldo antes de aplicar",
        );
        if (action === "confirm" || action === "apply") {
          download(result, `zuma-lote-${result.batchId}.json`);
        }
      }
    } catch {
      if (action === "confirm" || action === "apply") {
        setMustCheck(true);
      }
      setMessage(
        "No se confirmó el resultado. Consulta el estado o los lotes recientes antes de repetir una escritura",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <details className="admin-card">
      <summary>Revisar, confirmar y aplicar precios, costos y existencias por SKU</summary>
      <p>
        1. Descarga y completa el CSV. 2. Revisa diferencias. 3. Confirma y descarga el respaldo. 4.
        Aplica el lote completo. COMERCIAL exige valores reales explícitos e identidad verificada.
        La fotografía auténtica es opcional: si falta, se utiliza el marcador provisional. PRUEBA
        conserva su condición. Ningún paso habilita ventas reales.
      </p>
      <form action={endpoint} method="get" className="admin-form">
        <input type="hidden" name="brand" value={brand} />
        <input type="hidden" name="category" value={category} />
        <input type="hidden" name="q" value={q} />
        <label>
          Lote de 250 variantes, según marca, categoría y búsqueda actuales
          <input name="page" type="number" min="1" max="100" defaultValue="1" required />
        </label>
        <button type="submit">Descargar plantilla privada CSV</button>
      </form>
      <p>
        Abre el CSV en Excel importando SKU como texto para conservar ceros. Marca SI, completa
        únicamente los nuevos valores, PRUEBA o COMERCIAL y el motivo. Vacío conserva el valor; cero
        es explícito. Los costos son privados: guarda y comparte la hoja únicamente con personas
        autorizadas. Para COMERCIAL completa precio, costo y stock físico reales aunque coincidan
        con los actuales; para encargo no indiques stock. No heredes importes de revista ni
        cantidades simuladas.
      </p>
      <label>
        CSV completado
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => void load(event.target.files?.[0])}
        />
      </label>
      <button type="button" disabled={!text || busy} onClick={() => void send("preview")}>
        {busy ? "Revisando…" : "Revisar diferencias sin aplicar"}
      </button>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {preview && (
        <>
          <p>
            {preview.rows.length} filas revisables · {preview.errors.length} incidencias ·{" "}
            {preview.skipped} sin seleccionar.
          </p>
          {!preview.applicationEnabled && (
            <p className="admin-notice">
              Aplicación bloqueada: falta autorizar y aplicar la migración 0010. Puedes seguir
              preparando y descargando propuestas sin escrituras.
            </p>
          )}
          {!!preview.blockers?.length && (
            <ul>
              {preview.blockers.map((b, index) => (
                <li key={index}>
                  {b.sku}: {b.message}
                </li>
              ))}
            </ul>
          )}
          {preview.errors.length > 0 && (
            <ul>
              {preview.errors.map((error, index) => (
                <li key={index}>
                  Fila {error.row}: {error.message}
                </li>
              ))}
            </ul>
          )}
          <div className="overflow-x-auto">
            <table className="admin-table">
              <caption>
                Valores actuales → propuesta. Stock físico y reservas se mantienen separados.
              </caption>
              <thead>
                <tr>
                  <th>SKU / producto</th>
                  <th>Condición</th>
                  <th>Precio</th>
                  <th>Costo privado</th>
                  <th>Stock físico</th>
                  <th>Reservado</th>
                  <th>Propuesta / motivo</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.operationId}>
                    <td>
                      {row.sku}
                      <br />
                      {row.name} · {row.label}
                    </td>
                    <td>
                      {row.current.dataState}
                      <p>{row.warning}</p>
                    </td>
                    <td>
                      {money(row.current.price)} → {money(row.proposed.price)}
                    </td>
                    <td>
                      {money(row.current.cost)} → {money(row.proposed.cost)}
                    </td>
                    <td>
                      {row.current.physical ?? "No aplica"} → {row.proposed.physical ?? "No aplica"}
                    </td>
                    <td>{row.current.reserved ?? "No aplica"}</td>
                    <td>
                      {row.intent}: {row.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            He revisado y aprobado los valores nuevos de las filas seleccionadas. Confirmar guarda
            un respaldo privado; solo Aplicar cambia precios, costos y stock.
          </label>
          {preview.rows.some((r) => r.intent === "COMERCIAL") && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={identityConfirmed}
                  disabled={busy}
                  onChange={(e) => setIdentityConfirmed(e.target.checked)}
                />
                Confirmo identidad, SKU, presentación y valores reales de todas las filas COMERCIAL.
              </label>
              {preview.photoConfirmationRequired && (
                <label>
                  <input
                    type="checkbox"
                    checked={photoConfirmed}
                    disabled={busy}
                    onChange={(e) => setPhotoConfirmed(e.target.checked)}
                  />
                  He revisado y apruebo las fotografías auténticas presentes. Las demás filas pueden
                  conservar el marcador provisional, que no representa el artículo real.
                </label>
              )}
            </>
          )}
          <button
            type="button"
            disabled={
              busy ||
              !confirmed ||
              !preview.rows.length ||
              !!preview.errors.length ||
              !!batch ||
              mustCheck ||
              (!!preview.applicationEnabled &&
                (!!preview.blockers?.length ||
                  (preview.rows.some((r) => r.intent === "COMERCIAL") &&
                    (!identityConfirmed ||
                      (!!preview.photoConfirmationRequired && !photoConfirmed)))))
            }
            onClick={() => void send(preview.applicationEnabled ? "confirm" : "proposal")}
          >
            {preview.applicationEnabled
              ? "Confirmar lote y descargar respaldo"
              : "Descargar propuesta sin aplicar"}
          </button>
        </>
      )}
      {batch && (
        <section className="admin-card">
          <h3>Lote {batch.batchId}</h3>
          <p>
            {batch.count} variantes ·{" "}
            {batch.applied ? "APLICADO COMPLETO" : "CONFIRMADO, SIN APLICAR"}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => download(batch, `zuma-lote-${batch.batchId}.json`)}
          >
            Descargar respaldo e historial privados
          </button>
          <button type="button" disabled={busy} onClick={() => void send("status")}>
            Consultar estado actual
          </button>
          {!batch.applied && (
            <>
              <div className="overflow-x-auto">
                <table className="admin-table">
                  <caption>Respaldo confirmado y valores a aplicar</caption>
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Precio</th>
                      <th>Costo privado</th>
                      <th>Stock físico</th>
                      <th>Destino</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batch.rows.map((r) => (
                      <tr key={r.input.operationId}>
                        <td>{r.input.sku}</td>
                        <td>
                          {money(r.before.price)} → {money(r.input.price ?? r.before.price)}
                        </td>
                        <td>
                          {money(r.before.cost)} → {money(r.input.cost ?? r.before.cost)}
                        </td>
                        <td>
                          {r.before.physical ?? "No aplica"} →{" "}
                          {r.input.physical ?? r.before.physical ?? "No aplica"}
                        </td>
                        <td>{r.input.intent}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={applyConfirmed}
                  disabled={busy || mustCheck}
                  onChange={(e) => setApplyConfirmed(e.target.checked)}
                />
                Aplicar únicamente estas variantes. Cualquier incidencia revierte el lote completo.
              </label>
              <button
                type="button"
                disabled={busy || !applyConfirmed || mustCheck}
                onClick={() => void send("apply")}
              >
                Aplicar lote completo
              </button>
            </>
          )}
        </section>
      )}
      <button type="button" disabled={busy} onClick={() => void send("history")}>
        Recuperar lotes recientes e historial
      </button>
      {!!recent.length && (
        <ul>
          {recent.map((r) => (
            <li key={r.batchId}>
              {r.batchId} · {r.count} variantes ·{" "}
              {r.appliedCount === r.count
                ? "Aplicado"
                : r.appliedCount === 0
                  ? "Pendiente"
                  : "Inconsistencia: requiere revisión técnica"}{" "}
              <button type="button" disabled={busy} onClick={() => void send("status", r)}>
                Revisar este lote
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
