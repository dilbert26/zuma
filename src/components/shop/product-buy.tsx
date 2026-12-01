"use client";
import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { updateCart, useCart } from "./cart-store";
import { formatBolivianos } from "../../services/pricing/money";
import type { ShopProduct } from "../../schemas/commerce";
const subscribe = () => () => {};
export function ProductBuy({ product }: { product: ShopProduct }) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [selected, setSelected] = useState(product.variants[0].id),
    [quantity, setQuantity] = useState(1),
    [message, setMessage] = useState("");
  const cart = useCart(),
    variant = product.variants.find((v) => v.id === selected)!;
  const canBuy = variant.availabilityMode === "on_request" || (variant.available ?? 0) >= quantity;
  return (
    <div className="shop-buy">
      <label>
        Presentación
        <select
          value={selected}
          onChange={(e) => {
            setSelected(e.target.value);
            setQuantity(1);
            setMessage("");
          }}
        >
          {product.variants.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label} · Bs {formatBolivianos(BigInt(v.sellingPriceCents ?? v.regularPriceCents))}
            </option>
          ))}
        </select>
      </label>
      {variant.promotionName && (
        <p className="shop-muted">
          <del>Bs {formatBolivianos(BigInt(variant.regularPriceCents))}</del> ·{" "}
          {variant.promotionName}
        </p>
      )}
      <p className="shop-price">
        Bs {formatBolivianos(BigInt(variant.sellingPriceCents ?? variant.regularPriceCents))}
      </p>
      {variant.promotionName && (
        <p className="shop-muted">
          Oferta sujeta a vigencia y cupo al confirmar. El precio final de la cantidad elegida se
          valida en el carrito.
        </p>
      )}
      <p>
        {variant.availabilityMode === "on_request"
          ? "Disponible por encargo · plazo por coordinar"
          : variant.available
            ? `${variant.available} disponibles`
            : "Agotado por el momento"}
      </p>
      <label>
        Cantidad
        <input
          type="number"
          step={1}
          value={quantity}
          min={1}
          max={Math.max(1, Math.min(99, variant.available ?? 99))}
          disabled={variant.availabilityMode === "stock" && !variant.available}
          onChange={(e) => {
            if (Number.isInteger(Number(e.target.value))) {
              setQuantity(Math.min(99, Math.max(1, Number(e.target.value) || 1)));
            }
          }}
        />
      </label>
      <button
        className="button button-wine"
        disabled={!ready || !canBuy}
        onClick={() => {
          try {
            const current = cart.find((l) => l.variantId === selected)?.quantity ?? 0;
            const total = current + quantity;
            if (total > 99 || (variant.available !== null && total > variant.available)) {
              setMessage("Revisa las unidades que ya tienes en el carrito");
              return;
            }
            updateCart(selected, total);
            setMessage("Añadido a tu carrito");
          } catch {
            setMessage(
              "El navegador no permitió guardar el carrito. Revisa sus permisos de almacenamiento",
            );
          }
        }}
      >
        {canBuy ? "Añadir al carrito" : "Sin existencias"}
      </button>
      <p role="status">
        {message} {message.startsWith("Añadido") && <Link href="/carrito">Ver carrito →</Link>}
      </p>
      <p className="shop-muted">
        Precios en bolivianos. El carrito no reserva unidades. La disponibilidad se confirma al
        revisar tu solicitud.
      </p>
    </div>
  );
}
