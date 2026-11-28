import { randomUUID } from "node:crypto";
import {
  catalogApprovalBatchSchema,
  type CatalogApproval,
} from "../../schemas/catalog-approval.ts";
import type { CatalogReviewRow } from "../../types/catalog-approval.ts";
import { parseBolivianos } from "../pricing/money.ts";

export const APPROVAL_COLUMNS = [
  "Aprobar",
  "Ficha",
  "Revision",
  "Operacion",
  "Marca",
  "Codigo",
  "Nombre",
  "Presentacion",
  "SKU",
  "Precio_venta_Bs",
  "Costo_privado_Bs",
  "Disponibilidad",
  "Stock_inicial",
  "Identidad_confirmada",
  "Foto_aprobada",
  "Activar_marca_categoria",
  "Publicar",
  "Incidencias",
  "Advertencias",
  "Paginas",
  "Contenido",
  "Componentes",
  "Referencia_historica_NO_VIGENTE",
];
export function approvalSheetRows(rows: CatalogReviewRow[]): string[][] {
  return [
    APPROVAL_COLUMNS,
    ...rows.map((r) => [
      "",
      r.sourceId,
      r.revision,
      randomUUID(),
      r.brand,
      r.code,
      r.name,
      r.proposedLabel,
      r.proposedSku,
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      r.issues.join("; "),
      r.warnings.join("; "),
      r.pages.join(", "),
      JSON.stringify(r.specifications),
      r.specifications.components
        .map((c) => `${c.quantity} x ${c.name}${c.code ? " (" + c.code + ")" : ""}`)
        .join("; "),
      r.historicalPrices
        .map(
          (p) =>
            `p${p.page}: campaña=${p.campaignCents ?? "no indicado"} centavos; regular=${p.regularCents ?? "no indicado"}; ${p.kind}; ${p.conditions ?? ""}`,
        )
        .join(" | "),
    ]),
  ];
}
const boolean = (value: string) => {
  if (value !== "SI" && value !== "NO") {
    throw new Error("Indica SI o NO explícitamente");
  }
  return value === "SI";
};
export function parseApprovalSheet(matrix: string[][]): {
  rows: CatalogApproval[];
  errors: { row: number; message: string }[];
  skipped: number;
} {
  if (
    matrix.length < 2 ||
    matrix.length > 251 ||
    JSON.stringify(matrix[0]) !== JSON.stringify(APPROVAL_COLUMNS)
  ) {
    throw new Error("La plantilla no coincide o supera 250 artículos");
  }
  const rows: CatalogApproval[] = [],
    errors: { row: number; message: string }[] = [];
  let skipped = 0;
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i];
    if (
      cells.length > APPROVAL_COLUMNS.length ||
      cells.some(
        (c) => typeof c !== "string" || c.length > 20000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(c),
      )
    ) {
      errors.push({ row: i + 1, message: "Fila o contenido no admitido" });
      continue;
    }
    if (!cells[0] || cells[0] === "NO") {
      skipped++;
      continue;
    }
    try {
      if (cells[0] !== "SI" || !/^\d{1,7}$/.test(cells[12])) {
        throw new Error();
      }
      const input = {
        sourceId: cells[1],
        revision: cells[2],
        operationId: cells[3],
        brand: cells[4],
        commercialCode: cells[5],
        variant: {
          label: cells[7],
          sku: cells[8],
          regularPriceCents: parseBolivianos(cells[9].replace(",", ".")).toString(),
          acquisitionCostCents: parseBolivianos(cells[10].replace(",", ".")).toString(),
          availabilityMode: cells[11],
          isActive: true,
        },
        stock: Number(cells[12]),
        identityConfirmed: boolean(cells[13]),
        photoApproved: boolean(cells[14]),
        activateTaxonomies: boolean(cells[15]),
        publish: boolean(cells[16]),
      };
      rows.push(catalogApprovalBatchSchema.parse({ rows: [input] }).rows[0]);
    } catch {
      errors.push({
        row: i + 1,
        message:
          "Revisa importes en Bs, stock, código como texto, modalidad stock/on_request y confirmaciones SI/NO. No se aceptan campos obligatorios vacíos",
      });
    }
  }
  if (
    new Set(rows.map((r) => r.sourceId)).size !== rows.length ||
    new Set(rows.map((r) => r.operationId)).size !== rows.length ||
    new Set(rows.map((r) => r.variant.sku)).size !== rows.length
  ) {
    errors.push({ row: 1, message: "La plantilla repite artículos u operaciones" });
  }
  return { rows, errors, skipped };
}

/** CSV delimitado por punto y coma. Nunca interpreta fórmulas ni convierte celdas vacías a cero. */
export function encodeApprovalCsv(matrix: string[][]) {
  return (
    "\ufeff" +
    matrix
      .map((row) =>
        row
          .map(
            (cell) =>
              '"' + (/^[=+@\-\t\r\n]/.test(cell) ? "'" + cell : cell).replaceAll('"', '""') + '"',
          )
          .join(";"),
      )
      .join("\r\n")
  );
}
export function decodeApprovalCsv(text: string): string[][] {
  if (Buffer.byteLength(text) > 2000000) {
    throw new Error("Archivo demasiado grande");
  }
  text = text.replace(/^\ufeff/, "");
  const rows: string[][] = [],
    row: string[] = [];
  let cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && !cell && !closed) {
      quoted = true;
    } else if (ch === ";" || ch === "\n" || ch === "\r") {
      row.push(cell);
      cell = "";
      closed = false;
      if (ch !== ";") {
        if (ch === "\r" && text[i + 1] === "\n") {
          i++;
        }
        rows.push([...row]);
        row.length = 0;
      }
    } else {
      if (closed || ch === '"') {
        throw new Error("CSV inválido");
      }
      cell += ch;
    }
    if (cell.length > 20000 || row.length > APPROVAL_COLUMNS.length || rows.length > 251) {
      throw new Error("Archivo fuera de límites");
    }
  }
  if (quoted) {
    throw new Error("CSV incompleto");
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
