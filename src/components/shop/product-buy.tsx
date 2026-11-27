"use client";
import { useState } from "react";
import Link from "next/link";
import { updateCart, useCart } from "./cart-store";
import { formatBolivianos } from "../../services/pricing/money";
import type { ShopProduct } from "../../schemas/commerce";
export function ProductBuy({ product }: { product: ShopProduct }) {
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
              {v.label} · Bs {formatBolivianos(BigInt(v.regularPriceCents))}
            </option>
          ))}
        </select>
      </label>
      <p className="shop-price">Bs {formatBolivianos(BigInt(variant.regularPriceCents))}</p>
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
          value={quantity}
          min={1}
          max={Math.max(1, Math.min(99, variant.available ?? 99))}
          disabled={variant.availabilityMode === "stock" && !variant.available}
          onChange={(e) => setQuantity(Math.min(99, Math.max(1, Number(e.target.value) || 1)))}
        />
      </label>
      <button
        className="button button-wine"
        disabled={!canBuy}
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
