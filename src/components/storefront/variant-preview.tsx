"use client";
import { useState } from "react";
import Link from "next/link";
import type { DemoProduct } from "../../config/demo-catalog";
import { demoPrice } from "../../config/demo-catalog.ts";
import { Icon } from "./icon";
export function VariantPreview({ product }: { product: DemoProduct }) {
  const [selected, setSelected] = useState(product.variants[0].id);
  const variant = product.variants.find((item) => item.id === selected) ?? product.variants[0];
  return (
    <div className="variant-panel">
      <p className="detail-price">
        {demoPrice(variant.priceCents)}
        <span>Precio de demostración, no oficial</span>
      </p>
      <fieldset>
        <legend>Elige una presentación de muestra</legend>
        <div className="variant-options">
          {product.variants.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={variant.id === item.id}
              onClick={() => setSelected(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </fieldset>
      <Link
        href={`/solicitud?producto=${product.slug}&variante=${variant.id}`}
        className="button button-wine"
      >
        <Icon name="bag" size={20} />
        Ver selección de muestra
        <Icon name="arrow" size={19} />
      </Link>
      <p className="demo-disclaimer">
        Solo para explorar el diseño. No se envía una solicitud, no se reserva inventario y no se
        realiza ningún cobro.
      </p>
    </div>
  );
}
