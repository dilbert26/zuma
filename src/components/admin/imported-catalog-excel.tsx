"use client";
import { useState } from "react";
import type { CatalogApproval, ApprovalFilters } from "../../schemas/catalog-approval";
import { formatBolivianos } from "../../services/pricing/money";
export function ExcelReview({ filters, enabled }: { filters: ApprovalFilters; enabled: boolean }) {
  const [rows, setRows] = useState<CatalogApproval[]>([]),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState(false),
    [message, setMessage] = useState("");
  async function upload(file?: File) {
    if (!file) {
      return;
    }
    setBusy(true);
    setChecked(false);
    setRows([]);
    setMessage("");
    try {
      if (file.size > 2000000 || !file.name.toLowerCase().endsWith(".csv")) {
        throw new Error("Utiliza la plantilla CSV de hasta 2 MB (compatible con Excel)");
      }
      const response = await fetch("/api/admin/importados/hoja", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: await file.text() }),
        }),
        result = await response.json();
      if (!response.ok) {
        throw new Error(result.error);
      }
      if (result.errors.length) {
        throw new Error(
          result.errors
            .map((e: { row: number; message: string }) => `Fila ${e.row}: ${e.message}`)
            .join(" · "),
        );
      }
      setRows(result.rows);
      setMessage(
        `${result.rows.length} artículos seleccionados y ${result.skipped} omitidos. Revisa la vista previa`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo leer la plantilla");
    } finally {
      setBusy(false);
    }
  }
  async function execute(apply = false) {
    setBusy(true);
    setMessage("");
    try {
      const results = [];
      for (let i = 0; i < rows.length; i += 25) {
        const response = await fetch(
            `/api/admin/importados?action=${apply ? "approve" : "preview"}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ rows: rows.slice(i, i + 25) }),
            },
          ),
          result = await response.json();
        if (!response.ok) {
          throw new Error(result.error);
        }
        if (apply) {
          results.push(...result.rows);
          if (
            result.rows.some((r: { state: string }) => !["approved", "reused"].includes(r.state))
          ) {
            setChecked(false);
            throw new Error(
              `El lote se detuvo. ${results.filter((r) => ["approved", "reused"].includes(r.state)).length} confirmados. Consulta el estado antes de reintentar`,
            );
          }
        }
      }
      setChecked(!apply);
      setMessage(
        apply
          ? `${results.length} aprobaciones confirmadas. Recarga el listado para comprobar el estado`
          : "Vista previa validada contra el servidor. No se guardó nada todavía",
      );
      if (apply) {
        setRows([]);
      }
    } catch (error) {
      setChecked(false);
      setMessage(
        error instanceof Error
          ? error.message
          : "Resultado sin confirmar. Consulta el listado antes de reintentar",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="admin-muted">
        CSV UTF-8 compatible con Excel. Importa las columnas como texto para conservar ceros
        iniciales. Si editas en Excel, guarda una copia como CSV antes de importarla aquí. Importes
        en Bs; modalidades: stock / on_request; confirmaciones: SI / NO. Máximo 250 artículos por
        archivo.
      </p>
      <p className="admin-muted">
        La descarga incluye como máximo los primeros 250 artículos del filtro. Para revisar otros
        lotes, acota por marca, categoría o código.
      </p>
      <a
        className="admin-button"
        href={`/api/admin/importados/hoja?${new URLSearchParams({ ...filters, page: "1" } as Record<string, string>)}`}
      >
        Descargar plantilla del filtro
      </a>
      <label>
        Importar decisiones comerciales
        <input
          type="file"
          accept=".csv"
          disabled={busy}
          onChange={(e) => void upload(e.target.files?.[0])}
        />
      </label>
      {rows.length > 0 && (
        <>
          <div className="admin-import-scroll">
            <table>
              <thead>
                <tr>
                  <th>Marca</th>
                  <th>Código</th>
                  <th>SKU</th>
                  <th>Venta Bs</th>
                  <th>Costo privado Bs</th>
                  <th>Stock</th>
                  <th>Publicar</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.sourceId}>
                    <td>{r.brand}</td>
                    <td>{r.commercialCode}</td>
                    <td>{r.variant.sku}</td>
                    <td>{formatBolivianos(BigInt(r.variant.regularPriceCents))}</td>
                    <td>{formatBolivianos(BigInt(r.variant.acquisitionCostCents))}</td>
                    <td>{r.stock}</td>
                    <td>{r.publish ? "SI" : "NO"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button className="admin-button" disabled={busy} onClick={() => void execute()}>
            Validar lote sin guardar
          </button>
          <button
            className="admin-button"
            disabled={busy || !checked || !enabled}
            onClick={() => void execute(true)}
          >
            Confirmar las {rows.length} aprobaciones
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
