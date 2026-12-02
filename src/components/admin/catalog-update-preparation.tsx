"use client";

import { useRef, useState } from "react";
import type { UpdatePlanPreview } from "../../services/catalog/update-sheet";
import { formatBolivianos } from "../../services/pricing/money";

const endpoint = "/api/admin/importados/actualizaciones";
const money = (value: string) => `${formatBolivianos(BigInt(value))} Bs`;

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
  async function load(file: File | undefined) {
    setPreview(null);
    setConfirmed(false);
    setText("");
    setMessage("");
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
  async function send(confirm: boolean) {
    if (lock.current || !text || (confirm && (!preview || !confirmed))) {
      return;
    }
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${endpoint}?action=${confirm ? "confirm" : "preview"}`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify(
          confirm ? { text, expectedSha256: preview!.planSha256, confirm: true } : { text },
        ),
      });
      const result = await response.json();
      if (!response.ok) {
        setPreview(null);
        setConfirmed(false);
        setMessage(
          response.status === 401
            ? "Inicia sesión nuevamente antes de revisar la propuesta"
            : "No se pudo validar la propuesta. Revisa el CSV o descarga una plantilla actual",
        );
        return;
      }
      if (confirm) {
        if (result.applied !== false || result.purpose !== "proposal_only") {
          throw new Error();
        }
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = "zuma-propuesta-comercial-revisada.json";
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMessage(
          "Propuesta descargada. No se aplicaron cambios ni se aprobaron datos para producción",
        );
      } else {
        setPreview(result);
        setConfirmed(false);
      }
    } catch {
      setPreview(null);
      setConfirmed(false);
      setMessage("No se completó la revisión. No se modificaron datos");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <details className="admin-card">
      <summary>Preparar precios, costos y existencias por SKU · sin escrituras</summary>
      <p>
        Para variantes que ya existen. Los artículos provisionales conservan su condición de prueba.
        Esta herramienta confirma una propuesta descargable; todavía no aplica actualizaciones.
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
        autorizadas.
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
      <button type="button" disabled={!text || busy} onClick={() => void send(false)}>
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
            He revisado las diferencias. Confirmo únicamente esta propuesta, sin cambios en la base
            de datos.
          </label>
          <button
            type="button"
            disabled={busy || !confirmed || !preview.rows.length || !!preview.errors.length}
            onClick={() => void send(true)}
          >
            Confirmar y descargar propuesta
          </button>
        </>
      )}
    </details>
  );
}
