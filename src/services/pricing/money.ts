// Límite técnico compartido con la migración; todos los importes son centavos BOB.
export const MAX_MONEY_CENTS = BigInt("999999999999");
export const MAX_QUANTITY = 2147483647;
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const BASIS_POINTS = BigInt(10000);

function checkedAmount(value: bigint): bigint {
  if (typeof value !== "bigint" || value < ZERO || value > MAX_MONEY_CENTS) {
    throw new RangeError("Importe fuera del rango permitido");
  }
  return value;
}

/** Acepta únicamente centavos enteros canónicos; nunca convierte mediante Number. */
export function parseCents(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,11})(?![\s\S])/.test(value)) {
    throw new TypeError("Los centavos deben ser una cadena entera canónica");
  }
  return checkedAmount(BigInt(value));
}

/** Entrada decimal explícita en bolivianos: sin separadores, exponentes ni signos. */
export function parseBolivianos(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?(?![\s\S])/.test(value)) {
    throw new TypeError("Importe decimal inválido");
  }
  const [whole, fraction = ""] = value.split(".");
  return checkedAmount(BigInt(whole) * HUNDRED + BigInt(fraction.padEnd(2, "0")));
}

export function serializeCents(value: bigint): string {
  return checkedAmount(value).toString();
}

export function formatBolivianos(value: bigint): string {
  checkedAmount(value);
  return `${value / HUNDRED}.${(value % HUNDRED).toString().padStart(2, "0")}`;
}

export function lineTotal(unitPrice: bigint, quantity: number): bigint {
  checkedAmount(unitPrice);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw new RangeError("Cantidad inválida");
  }
  return checkedAmount(unitPrice * BigInt(quantity));
}

export function sumAmounts(values: readonly bigint[]): bigint {
  return values.reduce((sum, value) => checkedAmount(sum + checkedAmount(value)), ZERO);
}

/** Redondea el precio final al centavo más cercano; los empates se redondean arriba. */
export function applyPercentageDiscount(unitPrice: bigint, discountBasisPoints: number): bigint {
  checkedAmount(unitPrice);
  if (
    !Number.isInteger(discountBasisPoints) ||
    discountBasisPoints < 0 ||
    discountBasisPoints > 10000
  ) {
    throw new RangeError("Descuento inválido");
  }
  return checkedAmount(
    (unitPrice * (BASIS_POINTS - BigInt(discountBasisPoints)) + BASIS_POINTS / BigInt(2)) /
      BASIS_POINTS,
  );
}
