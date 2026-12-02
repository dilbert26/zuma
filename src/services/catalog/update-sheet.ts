import { randomUUID } from "node:crypto";
import { z } from "zod";
import { centsSchema } from "../../schemas/catalog.ts";
import { decodeApprovalCsv, encodeApprovalCsv } from "./approval-sheet.ts";
import { digest } from "./import-manifest.ts";
import { parseBolivianos, formatBolivianos } from "../pricing/money.ts";

export const UPDATE_COLUMNS = [
  "Seleccionar",
  "Operacion",
  "SKU",
  "Variante",
  "Revision",
  "Producto",
  "Estado_actual",
  "Precio_actual_Bs",
  "Costo_actual_privado_Bs",
  "Stock_fisico_actual",
  "Reservado_actual",
  "Nuevo_precio_Bs",
  "Nuevo_costo_privado_Bs",
  "Nuevo_stock_fisico",
  "Propuesta_PRUEBA_o_COMERCIAL",
  "Motivo",
];
export class CatalogUpdatePlanError extends Error {
  readonly reason: "sheet" | "identity" | "stock" | "changed";
  constructor(reason: "sheet" | "identity" | "stock" | "changed" = "changed") {
    super(
      {
        sheet: "Formato CSV inválido. Utiliza la plantilla descargada, con un máximo de 250 filas",
        identity:
          "SKU o variante desconocidos, duplicados o modificados. Descarga una plantilla actual",
        stock:
          "El stock físico debe corresponder a una variante de stock y cubrir las unidades reservadas",
        changed:
          "Los datos cambiaron o la propuesta no coincide. Revisa una plantilla actual antes de confirmar",
      }[reason],
    );
    this.reason = reason;
  }
}
export const updateSnapshotSchema = z.strictObject({
  variantId: z.uuid(),
  productId: z.uuid(),
  sku: z.string().min(1).max(64),
  name: z.string().max(200),
  label: z.string().max(120),
  price: centsSchema,
  cost: centsSchema,
  physical: z.number().int().nonnegative().nullable(),
  reserved: z.number().int().nonnegative().nullable(),
  mode: z.enum(["stock", "on_request"]),
  active: z.boolean(),
  status: z.enum(["draft", "published", "disabled"]),
  dataState: z.enum([
    "PROVISIONAL_DE_PRUEBA",
    "APROBACION_COMERCIAL_REGISTRADA",
    "PENDIENTE_CONFIRMACION_COMERCIAL",
    "COMERCIAL_DEFINITIVO",
  ]),
});
export type UpdateSnapshot = z.infer<typeof updateSnapshotSchema>;
export const updateRowSchema = z
  .strictObject({
    operationId: z.uuid(),
    variantId: z.uuid(),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    sku: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Z0-9]+(?:[-._][A-Z0-9]+)*$/),
    price: centsSchema.refine((v) => v !== "0").nullable(),
    cost: centsSchema.nullable(),
    physical: z.number().int().min(0).max(1000000).nullable(),
    intent: z.enum(["PRUEBA", "COMERCIAL"]),
    reason: z
      .string()
      .trim()
      .min(3)
      .max(1000)
      .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v)),
  })
  .refine((v) => v.price !== null || v.cost !== null || v.physical !== null);
export type UpdateRow = z.infer<typeof updateRowSchema>;
export const updateRevision = (record: UpdateSnapshot) => digest(record);
const amount = (value: string) =>
  value === "" ? null : parseBolivianos(value.replace(",", ".")).toString();
export function updateSheet(records: UpdateSnapshot[]) {
  return encodeApprovalCsv([
    UPDATE_COLUMNS,
    ...records.map((r) => [
      "",
      randomUUID(),
      r.sku,
      r.variantId,
      updateRevision(r),
      r.name + " · " + r.label,
      r.dataState,
      formatBolivianos(BigInt(r.price)),
      formatBolivianos(BigInt(r.cost)),
      r.physical === null ? "" : String(r.physical),
      r.reserved === null ? "" : String(r.reserved),
      "",
      "",
      "",
      "",
      "",
    ]),
  ]);
}
export function parseUpdateSheet(text: string) {
  let matrix: string[][];
  try {
    matrix = decodeApprovalCsv(text);
  } catch {
    throw new CatalogUpdatePlanError("sheet");
  }
  if (
    matrix.length < 2 ||
    matrix.length > 251 ||
    JSON.stringify(matrix[0]) !== JSON.stringify(UPDATE_COLUMNS)
  ) {
    throw new CatalogUpdatePlanError("sheet");
  }
  const rows: UpdateRow[] = [],
    sheetRows: number[] = [],
    errors: { row: number; message: string }[] = [];
  let skipped = 0;
  for (let i = 1; i < matrix.length; i++) {
    const c = matrix[i];
    if (!c[0] || c[0] === "NO") {
      skipped++;
      continue;
    }
    try {
      if (
        c.length !== UPDATE_COLUMNS.length ||
        c[0] !== "SI" ||
        (c[13] !== "" && !/^(0|[1-9][0-9]{0,6})$/.test(c[13]))
      ) {
        throw new Error();
      }
      rows.push(
        updateRowSchema.parse({
          operationId: c[1],
          sku: c[2],
          variantId: c[3],
          revision: c[4],
          price: amount(c[11]),
          cost: amount(c[12]),
          physical: c[13] === "" ? null : Number(c[13]),
          intent: c[14],
          reason: c[15],
        }),
      );
      sheetRows.push(i + 1);
    } catch {
      errors.push({
        row: i + 1,
        message:
          "Revisa SI/NO, SKU como texto, importes exactos en Bs, stock entero, propuesta PRUEBA/COMERCIAL y motivo. Vacío conserva el valor; cero es un valor explícito",
      });
    }
  }
  for (const key of ["sku", "variantId", "operationId"] as const) {
    if (new Set(rows.map((r) => r[key])).size !== rows.length) {
      errors.push({ row: 1, message: "La hoja repite SKU, variantes u operaciones" });
    }
  }
  return { rows, sheetRows, errors, skipped };
}
export function reviewUpdateRows(rows: UpdateRow[], records: UpdateSnapshot[]) {
  if (new Set(records.map((r) => r.sku)).size !== records.length) {
    throw new CatalogUpdatePlanError("identity");
  }
  return rows.map((row) => {
    const current = records.find((r) => r.sku === row.sku);
    if (!current || current.variantId !== row.variantId) {
      throw new CatalogUpdatePlanError("identity");
    }
    if (updateRevision(current) !== row.revision) {
      throw new CatalogUpdatePlanError("changed");
    }
    if (
      row.physical !== null &&
      (current.mode !== "stock" ||
        current.physical === null ||
        current.reserved === null ||
        row.physical < current.reserved)
    ) {
      throw new CatalogUpdatePlanError("stock");
    }
    const proposed = {
      price: row.price ?? current.price,
      cost: row.cost ?? current.cost,
      physical: row.physical ?? current.physical,
    };
    return {
      operationId: row.operationId,
      sku: row.sku,
      variantId: row.variantId,
      revision: row.revision,
      name: current.name,
      label: current.label,
      current: {
        price: current.price,
        cost: current.cost,
        physical: current.physical,
        reserved: current.reserved,
        dataState: current.dataState,
      },
      proposed,
      intent: row.intent,
      reason: row.reason,
      changedFields: (["price", "cost", "physical"] as const).filter(
        (key) => proposed[key] !== current[key],
      ),
      warning:
        row.intent === "COMERCIAL" && current.dataState === "PROVISIONAL_DE_PRUEBA"
          ? "La vista previa no retira la condición provisional. Aplicar COMERCIAL exige valores reales y evidencia; no cambia SKU ni habilita producción"
          : "Revisión pendiente de aplicación; no se modificó ningún dato",
    };
  });
}
export type UpdatePlanRow = ReturnType<typeof reviewUpdateRows>[number];
export interface UpdatePlanPreview {
  rows: UpdatePlanRow[];
  errors: { row: number; message: string }[];
  skipped: number;
  planSha256: string;
  applicationEnabled?: boolean;
  blockers?: { sku: string; message: string }[];
  photoConfirmationRequired?: boolean;
}
