"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useCart, updateCart } from "./cart-store";
import { formatBolivianos } from "../../services/pricing/money";
import { shopResponseSchemas } from "../../schemas/commerce";
import type { z } from "zod";
export interface CartViewLine {
  variantId: string;
  quantity: number;
  name: string;
  label: string;
  priceCents: string | null;
  totalCents?: string | null;
  discountCents?: string;
  available: number | null;
  canBuy: boolean;
  slug: string | null;
  image: string | null;
  alt: string | null;
}
export class ShopRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function shopPost<A extends keyof typeof shopResponseSchemas>(
  action: A,
  body: unknown,
  signal?: AbortSignal,
): Promise<z.infer<(typeof shopResponseSchemas)[A]>> {
  const response = await fetch("/api/shop/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(30000),
  });
  const value = await response.json();
  if (!response.ok) {
    throw new ShopRequestError(
      typeof value.error === "string" ? value.error : "No se confirmó la operación",
      response.status,
    );
  }
  return shopResponseSchemas[action].parse(value) as z.infer<(typeof shopResponseSchemas)[A]>;
}
export function CartPage() {
  const lines = useCart(),
    signature = JSON.stringify(lines);
  const [resolved, setResolved] = useState({
    signature: "",
    rows: [] as CartViewLine[],
    error: "",
  });
  const [storageError, setStorageError] = useState("");
  useEffect(() => {
    if (!lines.length) {
      return;
    }
    const controller = new AbortController();
    void shopPost("cart", lines, controller.signal)
      .then((rows) => setResolved({ signature, rows, error: "" }))
      .catch(() => {
        if (!controller.signal.aborted) {
          setResolved({
            signature,
            rows: [],
            error: "No se pudo actualizar el carrito. Recarga antes de continuar",
          });
        }
      });
    return () => controller.abort();
  }, [lines, signature]);
  if (!lines.length) {
    return (
      <main id="contenido" className="container shop-empty">
        <h1>Tu carrito espera algo especial.</h1>
        <p>Explora la colección y elige tus presentaciones favoritas.</p>
        <Link href="/catalogo" className="button button-wine">
          Ver catálogo
        </Link>
        <Link href="/pedido">Recuperar mi última solicitud</Link>
      </main>
    );
  }
  const loading = resolved.signature !== signature,
    total = resolved.rows.reduce(
      (n, l) =>
        n +
        (l.totalCents ? BigInt(l.totalCents) : BigInt(l.priceCents ?? "0") * BigInt(l.quantity)),
      BigInt(0),
    ),
    valid =
      !loading &&
      !resolved.error &&
      resolved.rows.length === lines.length &&
      resolved.rows.every((l) => l.canBuy);
  return (
    <main id="contenido" className="container shop-section">
      <p className="eyebrow">TU SELECCIÓN</p>
      <h1>
        Un pequeño <em>gusto para ti.</em>
      </h1>
      {storageError && <p role="alert">{storageError}</p>}
      {loading ? (
        <p role="status">Actualizando precios y disponibilidad…</p>
      ) : resolved.error ? (
        <p role="alert">{resolved.error}</p>
      ) : (
        <div className="shop-cart-grid">
          <section>
            {resolved.rows.map((l) => (
              <article className="shop-cart-line" key={l.variantId}>
                {l.image && (
                  <Image src={l.image} alt={l.alt ?? l.name} width={100} height={110} unoptimized />
                )}
                <div>
                  <h2>{l.slug ? <Link href={`/producto/${l.slug}`}>{l.name}</Link> : l.name}</h2>
                  <p>{l.label}</p>
                  <p>
                    {l.priceCents
                      ? `Bs ${formatBolivianos(BigInt(l.priceCents))}`
                      : "No disponible"}
                  </p>
                  {BigInt(l.discountCents ?? "0") > BigInt(0) && (
                    <p>
                      Descuento aplicado: Bs {formatBolivianos(BigInt(l.discountCents!))} · Total de
                      este artículo: Bs {formatBolivianos(BigInt(l.totalCents!))}
                    </p>
                  )}
                  {!l.canBuy && (
                    <p role="alert">
                      Producto no disponible en esta cantidad.{" "}
                      {l.available !== null ? `Disponibles: ${l.available}` : ""}
                    </p>
                  )}
                  <label>
                    Cantidad
                    <input
                      type="number"
                      value={l.quantity}
                      min={1}
                      max={99}
                      onChange={(e) => {
                        try {
                          updateCart(
                            l.variantId,
                            Math.max(1, Math.min(99, Number(e.target.value) || 1)),
                          );
                          setStorageError("");
                        } catch {
                          setStorageError(
                            "El navegador no pudo guardar el cambio. Revisa el almacenamiento disponible antes de continuar",
                          );
                        }
                      }}
                    />
                  </label>
                  <button
                    className="shop-text-button"
                    onClick={() => {
                      try {
                        updateCart(l.variantId, 0);
                        setStorageError("");
                      } catch {
                        setStorageError("No se pudo actualizar el carrito en este navegador");
                      }
                    }}
                  >
                    Quitar
                  </button>
                </div>
              </article>
            ))}
          </section>
          <aside className="shop-summary">
            <h2>Tu resumen</h2>
            <p>
              Subtotal <strong>Bs {formatBolivianos(total)}</strong>
            </p>
            <p className="shop-muted">
              Entrega y condiciones se confirmarán en el siguiente paso. Las solicitudes pendientes
              no reservan inventario.
            </p>
            {valid ? (
              <Link href="/checkout" className="button button-wine">
                Continuar con mi solicitud
              </Link>
            ) : (
              <p>Revisa el carrito antes de continuar.</p>
            )}
            <Link href="/catalogo">Seguir explorando</Link>
          </aside>
        </div>
      )}
    </main>
  );
}
