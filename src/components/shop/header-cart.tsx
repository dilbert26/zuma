"use client";
import Link from "next/link";
import { useCart } from "./cart-store";
export function ShopCartLink() {
  const lines = useCart(),
    count = lines.reduce((n, l) => n + l.quantity, 0);
  return (
    <Link href="/carrito" className="shop-cart-link" aria-label={`Carrito, ${count} unidades`}>
      Carrito <span>{count}</span>
    </Link>
  );
}
