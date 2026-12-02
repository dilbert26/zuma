"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import type { CatalogReviewResult, CatalogReviewRow } from "../../types/catalog-approval";
import {
  catalogApprovalBatchSchema,
  type CatalogApproval,
  type ApprovalFilters,
} from "../../schemas/catalog-approval";
import { approvalMessages } from "../../services/administration/catalog-review-labels";
import { parseBolivianos, formatBolivianos } from "../../services/pricing/money";

type Decision = {
  selected: boolean;
  operationId: string;
  sku: string;
  label: string;
  cost: string;
  price: string;
  stock: string;
  mode: string;
  identity: boolean;
  photo: boolean;
  activate: boolean;
  publish: boolean;
};
const money = (value: string) => parseBolivianos(value.replace(",", ".")).toString();
const displayMoney = (cents: string | null) =>
  cents === null ? "No indicado" : `${formatBolivianos(BigInt(cents))} Bs`;
function initial(row: CatalogReviewRow): Decision {
  return {
    selected: false,
    operationId: "",
    sku: row.proposedSku,
    label: row.proposedLabel,
    cost: "",
    price: "",
    stock: "",
    mode: "",
    identity: false,
    photo: false,
    activate: false,
    publish: false,
  };
}
export function ImportedCatalogReview({
  data,
  filters,
}: {
  data: CatalogReviewResult;
  filters: ApprovalFilters;
}) {
  const [decisions, setDecisions] = useState<Record<string, Decision>>({}),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [preview, setPreview] = useState<CatalogApproval[] | null>(null),
    [results, setResults] = useState<{ sourceId: string; state: string; reason?: string }[]>([]);
  function change(row: CatalogReviewRow, value: Partial<Decision>) {
    setDecisions((old) => ({
      ...old,
      [row.sourceId]: {
        ...(old[row.sourceId] ?? initial(row)),
        ...value,
        operationId: old[row.sourceId]?.operationId || crypto.randomUUID(),
      },
    }));
    setPreview(null);
    setMessage("");
  }
  async function send(action: string, rows: CatalogApproval[]) {
    const response = await fetch(`/api/admin/importados?action=${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "No se confirmó la operación");
    }
    return result;
  }
  async function prepare() {
    setBusy(true);
    setMessage("");
    setResults([]);
    try {
      const rows = data.items
        .filter((row) => decisions[row.sourceId]?.selected)
        .map((row) => {
          const d = decisions[row.sourceId];
          if (!/^\d{1,7}$/.test(d.stock)) {
            throw new Error("Indica explícitamente el stock de cada artículo, incluido cero");
          }
          return {
            sourceId: row.sourceId,
            commercialCode: row.code,
            brand: row.brand,
            revision: row.revision,
            operationId: d.operationId,
            variant: {
              sku: d.sku,
              label: d.label,
              acquisitionCostCents: money(d.cost),
              regularPriceCents: money(d.price),
              availabilityMode: d.mode,
              isActive: true,
            },
            stock: Number(d.stock),
            identityConfirmed: d.identity,
            photoApproved: d.photo,
            activateTaxonomies: d.activate,
            publish: d.publish,
          };
        });
      const parsed = catalogApprovalBatchSchema.safeParse({ rows });
      if (!parsed.success) {
        throw new Error(
          "Selecciona artículos y completa todos los importes, la modalidad y las confirmaciones. Publicar requiere imagen aprobada y disponibilidad",
        );
      }
      await send("preview", parsed.data.rows);
      setPreview(parsed.data.rows);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo revisar el lote");
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!preview || busy) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await send("approve", preview);
      setResults(result.rows);
      setPreview(null);
      setMessage(
        "Consulta los resultados por artículo. Recarga para ver su estado actual. No se reintentó ninguna operación automáticamente",
      );
    } catch {
      setMessage(
        "Resultado sin confirmar. Conserva esta página y recarga el listado en otra pestaña para consultar su estado antes de reintentar",
      );
    } finally {
      setBusy(false);
    }
  }
  const selected = data.items.filter((r) => decisions[r.sourceId]?.selected).length;
  const pageHref = (page: number) =>
    `?${new URLSearchParams({ ...filters, page: String(page) } as Record<string, string>).toString()}`;
  return (
    <>
      <div className="admin-stats">
        <div>
          <strong>{data.summary.total}</strong>
          <span>Fichas documentales</span>
        </div>
        <div>
          <strong>{data.summary.photographed}</strong>
          <span>Con fotografía</span>
        </div>
        <div>
          <strong>{data.summary.approved}</strong>
          <span>Aprobadas comercialmente</span>
        </div>
        <div>
          <strong>{data.summary.issues}</strong>
          <span>Con incidencias bloqueantes</span>
        </div>
      </div>
      <p className="admin-notice">
        {(data.summary.provisional ?? 0) > 0 &&
          `${data.summary.provisional} artículos contienen DATOS PROVISIONALES DE PRUEBA; no son aprobaciones comerciales. `}
        Los precios de campaña 18/2026 son históricos. Los campos comerciales comienzan vacíos.
        Aprobar convierte el mismo producto y crea una variante: no duplica la ficha ni reserva
        componentes de sets.
      </p>
      {!data.approvalEnabled && (
        <p className="admin-notice" role="status">
          La consulta y la vista previa están disponibles. Guardar aprobaciones requiere autorizar y
          aplicar la migración 0009; no se ha ejecutado automáticamente.
        </p>
      )}
      <form className="admin-fields" method="get">
        <label>
          Marca
          <select name="brand" defaultValue={filters.brand}>
            <option value="">Todas</option>
            <option value="esika">Ésika</option>
            <option value="cyzone">Cyzone</option>
            <option value="lbel">L’Bel</option>
          </select>
        </label>
        <label>
          Categoría
          <select name="category" defaultValue={filters.category}>
            <option value="">Todas</option>
            {data.categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Nombre o código
          <input name="q" defaultValue={filters.q} maxLength={100} />
        </label>
        <label>
          Fotografía
          <select name="photo" defaultValue={filters.photo}>
            <option value="all">Todas</option>
            <option value="verified">Con fotografía verificada</option>
            <option value="missing">Sin fotografía</option>
            <option value="small">Fotografía pequeña</option>
          </select>
        </label>
        <label>
          Revisión
          <select name="state" defaultValue={filters.state}>
            <option value="all">Todas</option>
            <option value="pending">Pendientes</option>
            <option value="approved">Aprobadas</option>
            <option value="issues">Con incidencias</option>
          </select>
        </label>
        <button className="admin-button">Filtrar</button>
      </form>
      <p className="admin-muted">
        {data.total} resultados · Página {data.page} · Hasta 25 artículos por aprobación
      </p>
      <section className="admin-import-excel" aria-label="Aprobación mediante Excel">
        <h2>Preparar un lote en Excel</h2>
        <p>
          Descarga las fichas filtradas, completa únicamente tus decisiones comerciales y revisa la
          vista previa antes de guardarlas.
        </p>
        <ExcelReview filters={filters} enabled={data.approvalEnabled} />
      </section>
      <fieldset disabled={busy} className="admin-form-lock">
        <div className="admin-list">
          {data.items.map((row) => {
            const d = decisions[row.sourceId] ?? initial(row);
            return (
              <article className="admin-import-card" key={row.sourceId}>
                <div className="admin-import-heading">
                  {row.photo ? (
                    <Image
                      src={row.photo.url}
                      alt={row.name}
                      width={110}
                      height={130}
                      loading="lazy"
                      unoptimized
                    />
                  ) : (
                    <span>
                      {row.provisional
                        ? "Imagen genérica en catálogo · Sin fotografía original"
                        : "Sin fotografía original"}
                    </span>
                  )}
                  <div>
                    <strong>{row.name}</strong>
                    <p>
                      {row.brand.toUpperCase()} · Código <b>{row.code}</b> · {row.category}
                    </p>
                    <small>
                      Páginas {row.pages.join(", ")} ·{" "}
                      {row.provisional
                        ? "DATOS PROVISIONALES DE PRUEBA · No confirmado comercialmente"
                        : row.commercialDefinitive
                          ? "DATOS COMERCIALES DEFINITIVOS · Sin autorización de lanzamiento"
                          : row.approved
                            ? "Conversión aprobada"
                            : "Pendiente de aprobación"}
                    </small>
                    <p>
                      <Link href={`/admin/productos/${row.productId}`}>
                        Consultar producto existente →
                      </Link>
                    </p>
                  </div>
                </div>
                {row.issues.map((i) => (
                  <p className="admin-error" key={i}>
                    {i}
                  </p>
                ))}
                {row.warnings.map((w) => (
                  <p className="admin-muted" key={w}>
                    {w}
                  </p>
                ))}
                <details>
                  <summary>Atributos, componentes y precios históricos</summary>
                  <dl className="admin-import-facts">
                    {Object.entries(row.specifications)
                      .filter(([key, value]) => value !== null && key !== "components")
                      .map(([key, value]) => (
                        <div key={key}>
                          <dt>
                            {(
                              {
                                kind: "Tipo",
                                saleUnit: "Unidad de venta",
                                netContent: "Contenido neto",
                                pieces: "Piezas",
                                dimensions: "Dimensiones",
                                presentation: "Presentación",
                                variant: "Tono / variante",
                                family: "Familia",
                                subcategory: "Subcategoría",
                                material: "Material",
                                additionalDeclaredContents: "Otros contenidos declarados",
                              } as Record<string, string>
                            )[key] ?? key}
                          </dt>
                          <dd>
                            {typeof value === "object" ? JSON.stringify(value) : String(value)}
                          </dd>
                        </div>
                      ))}
                  </dl>
                  {row.specifications.components.length > 0 && (
                    <ul>
                      {row.specifications.components.map((c, i) => (
                        <li key={i}>
                          {c.quantity} × {c.name} {c.code ? `(${c.code})` : ""}{" "}
                          {c.netContent ? `${c.netContent.value} ${c.netContent.unit}` : ""}
                          {c.gift ? " · Obsequio" : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  <ul>
                    {row.historicalPrices.map((p, i) => (
                      <li key={i}>
                        Página {p.page} · Campaña: {displayMoney(p.campaignCents)} · Regular:{" "}
                        {displayMoney(p.regularCents)} · {p.kind} ·{" "}
                        {p.conditions ?? "Sin condiciones indicadas"}
                      </li>
                    ))}
                  </ul>
                </details>
                {!row.approved && !row.issues.length && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={d.selected}
                        onChange={(e) => change(row, { selected: e.target.checked })}
                      />{" "}
                      Seleccionar para revisión comercial
                    </label>
                    {d.selected && (
                      <div className="admin-fields">
                        <label>
                          SKU propuesto (confirmar)
                          <input
                            value={d.sku}
                            maxLength={64}
                            onChange={(e) => change(row, { sku: e.target.value })}
                          />
                        </label>
                        <label>
                          Presentación comercial
                          <input
                            value={d.label}
                            maxLength={120}
                            onChange={(e) => change(row, { label: e.target.value })}
                          />
                        </label>
                        <label>
                          Precio de venta Bs
                          <input
                            inputMode="decimal"
                            value={d.price}
                            placeholder="Sin aprobar"
                            onChange={(e) => change(row, { price: e.target.value })}
                          />
                        </label>
                        <label>
                          Costo privado Bs
                          <input
                            inputMode="decimal"
                            value={d.cost}
                            placeholder="Sin aprobar"
                            onChange={(e) => change(row, { cost: e.target.value })}
                          />
                        </label>
                        <label>
                          Disponibilidad
                          <select
                            value={d.mode}
                            onChange={(e) => change(row, { mode: e.target.value })}
                          >
                            <option value="">Seleccionar</option>
                            <option value="stock">Stock propio</option>
                            <option value="on_request">Por encargo confirmado</option>
                          </select>
                        </label>
                        <label>
                          Existencias iniciales
                          <input
                            inputMode="numeric"
                            value={d.stock}
                            placeholder="Indicar explícitamente"
                            onChange={(e) => change(row, { stock: e.target.value })}
                          />
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={d.identity}
                            onChange={(e) => change(row, { identity: e.target.checked })}
                          />{" "}
                          Confirmo código, identidad, unidades y composición
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={d.photo}
                            onChange={(e) => change(row, { photo: e.target.checked })}
                          />{" "}
                          Revisé y apruebo la fotografía para uso comercial
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={d.activate}
                            onChange={(e) => change(row, { activate: e.target.checked })}
                          />{" "}
                          Autorizar activar marca y categoría (afecta su visibilidad)
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={d.publish}
                            onChange={(e) => change(row, { publish: e.target.checked })}
                          />{" "}
                          Publicar este artículo al aprobar
                        </label>
                        {!row.photo && (
                          <p>
                            Sin fotografía auténtica se mostrará una imagen provisional
                            identificada. No se utilizará la foto de otro artículo.
                          </p>
                        )}
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
        <div className="admin-pagination">
          {data.page > 1 && <Link href={pageHref(data.page - 1)}>← Anterior</Link>}
          {data.hasMore && <Link href={pageHref(data.page + 1)}>Siguiente →</Link>}
        </div>
        <button className="admin-button" onClick={prepare} disabled={busy || !selected}>
          Revisar {selected} artículos seleccionados
        </button>
      </fieldset>
      {preview && (
        <section className="admin-notice">
          <h2>Confirmación del lote</h2>
          <p>No se guardó todavía. Revisa estos importes privados y existencias:</p>
          <ul>
            {preview.map((p) => (
              <li key={p.sourceId}>
                {p.variant.sku} · Venta {displayMoney(p.variant.regularPriceCents)} · Costo{" "}
                {displayMoney(p.variant.acquisitionCostCents)} · {p.stock} unidades ·{" "}
                {p.publish ? "Publicar" : "Conservar borrador"}
              </li>
            ))}
          </ul>
          <button className="admin-button" disabled={busy || !data.approvalEnabled} onClick={apply}>
            Confirmar aprobación comercial
          </button>
          <button onClick={() => setPreview(null)} disabled={busy}>
            Volver a revisar
          </button>
        </section>
      )}
      {message && (
        <p role="status" className="admin-notice">
          {message}
        </p>
      )}
      {results.length > 0 && (
        <ul aria-label="Resultados del lote">
          {results.map((r) => (
            <li key={r.sourceId}>
              {data.items.find((i) => i.sourceId === r.sourceId)?.code} · {r.state}
              {r.reason
                ? `: ${approvalMessages[r.reason as keyof typeof approvalMessages] ?? r.reason}`
                : ""}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

import { ExcelReview } from "./imported-catalog-excel";
