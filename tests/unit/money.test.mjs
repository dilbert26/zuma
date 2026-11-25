import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_MONEY_CENTS,
  MAX_QUANTITY,
  parseCents,
  parseBolivianos,
  serializeCents,
  formatBolivianos,
  lineTotal,
  sumAmounts,
  applyPercentageDiscount,
} from "../../src/services/pricing/money.ts";

test("convierte bolivianos a centavos exactos y conserva dos decimales al presentar", () => {
  for (const [input, cents, formatted] of [
    ["0", "0", "0.00"],
    ["0.1", "10", "0.10"],
    ["19.99", "1999", "19.99"],
    ["125.5", "12550", "125.50"],
    ["9999999999.99", "999999999999", "9999999999.99"],
  ]) {
    const actual = parseBolivianos(input);
    assert.equal(actual, BigInt(cents));
    assert.equal(serializeCents(actual), cents);
    assert.equal(formatBolivianos(actual), formatted);
  }
});

test("rechaza decimales ambiguos, flotantes y entradas no canónicas", () => {
  for (const value of [
    "",
    " 1",
    "1 ",
    "1\n",
    "1\r\n",
    "01",
    ".50",
    "1.",
    "1.001",
    "1,50",
    "1e3",
    "+1",
    "-0",
    "-1",
    "NaN",
    "Infinity",
    "１２",
    "10000000000",
    1.2,
    null,
    {},
  ]) {
    assert.throws(() => parseBolivianos(value));
  }
});

test("los centavos del transporte son cadenas enteras, acotadas y sin normalización implícita", () => {
  assert.equal(parseCents("0"), BigInt(0));
  assert.equal(parseCents("1999"), BigInt(1999));
  assert.equal(parseCents("999999999999"), MAX_MONEY_CENTS);
  for (const value of ["00", "01", "1.0", "-1", " 1", "1\n", "1e2", "1000000000000", 99, null]) {
    assert.throws(() => parseCents(value));
  }
});

test("serializar o presentar no admite dinero negativo, desbordado ni de tipo incorrecto", () => {
  for (const value of [BigInt(-1), MAX_MONEY_CENTS + BigInt(1), 1, "1"]) {
    assert.throws(() => serializeCents(value));
    assert.throws(() => formatBolivianos(value));
  }
});

test("calcula líneas y sumas sin errores binarios", () => {
  assert.equal(lineTotal(parseBolivianos("0.10"), 3), BigInt(30));
  assert.equal(sumAmounts([parseBolivianos("0.10"), parseBolivianos("0.20")]), BigInt(30));
  assert.equal(sumAmounts([]), BigInt(0));
  assert.equal(lineTotal(BigInt(1), MAX_QUANTITY), BigInt(MAX_QUANTITY));
  assert.throws(() => lineTotal(MAX_MONEY_CENTS, 2));
  assert.throws(() => sumAmounts([MAX_MONEY_CENTS, BigInt(1)]));
  assert.throws(() => sumAmounts([BigInt(1), BigInt(-1)]));
});

test("no acepta cantidades fraccionarias, negativas, cero ni fuera del límite", () => {
  for (const quantity of [0, -1, 1.5, NaN, Infinity, MAX_QUANTITY + 1, "2", null]) {
    assert.throws(() => lineTotal(BigInt(100), quantity));
  }
});

test("el porcentaje usa puntos básicos y redondea el precio final, no descuentos sucesivos", () => {
  assert.equal(applyPercentageDiscount(BigInt(1999), 1500), BigInt(1699));
  assert.equal(applyPercentageDiscount(BigInt(1), 5000), BigInt(1));
  assert.equal(applyPercentageDiscount(BigInt(100), 1250), BigInt(88));
  assert.equal(applyPercentageDiscount(BigInt(100), 0), BigInt(100));
  assert.equal(applyPercentageDiscount(BigInt(100), 10000), BigInt(0));
  assert.equal(applyPercentageDiscount(MAX_MONEY_CENTS, 1), BigInt("999899999999"));
  for (const discount of [-1, 10001, 0.5, NaN, Infinity, "1500"]) {
    assert.throws(() => applyPercentageDiscount(BigInt(100), discount));
  }
});

test("ida y vuelta y monotonía dentro de los límites con datos sintéticos", () => {
  for (let value = 0; value <= 10000; value += 37) {
    const amount = BigInt(value);
    assert.equal(parseBolivianos(formatBolivianos(amount)), amount);
    assert.equal(parseCents(serializeCents(amount)), amount);
    const discounted = applyPercentageDiscount(amount, 3333);
    assert.ok(discounted >= BigInt(0) && discounted <= amount);
  }
});
