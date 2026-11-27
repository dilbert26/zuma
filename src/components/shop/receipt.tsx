"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { CART_KEY, RECEIPT_KEY, readCart, readReceipt, cartMatchesReceipt } from "../../lib/cart";
import { setCart } from "./cart-store";
import type { ShopReceipt } from "../../schemas/commerce";
import { formatBolivianos } from "../../services/pricing/money";
import { shopPost } from "./cart-page";
export function Receipt() {
  const [receipt, setReceipt] = useState<ShopReceipt | null>(null),
    [message, setMessage] = useState("Recuperando tu solicitud…"),
    [copied, setCopied] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let ref;
      try {
        ref = readReceipt(localStorage.getItem(RECEIPT_KEY));
      } catch {
        setMessage(
          "El navegador no permite recuperar la referencia guardada. Revisa sus permisos de almacenamiento; no se creó otra solicitud",
        );
        return;
      }
      if (!ref) {
        setMessage("No hay una referencia disponible en este navegador. No se creó otra solicitud");
        return;
      }
      try {
        const value = await shopPost(
          "receipt",
          { operationId: ref.operationId, receiptKey: ref.receiptKey },
          controller.signal,
        );
        setReceipt(value);
        setMessage("");
        try {
          if (
            ref.status === "pending" &&
            cartMatchesReceipt(readCart(localStorage.getItem(CART_KEY)), value.lines)
          ) {
            setCart([]);
          }
          localStorage.setItem(RECEIPT_KEY, JSON.stringify({ ...ref, status: "registered" }));
        } catch {
          setMessage(
            "La solicitud está registrada, pero no pudimos actualizar el almacenamiento del navegador. Conserva su número antes de salir",
          );
        }
      } catch {
        if (!controller.signal.aborted) {
          setMessage(
            "No se pudo recuperar la solicitud. Conserva tu referencia y vuelve a comprobar más tarde; no generes otra solicitud si el resultado anterior es incierto",
          );
        }
      }
    })();
    return () => controller.abort();
  }, []);
  if (!receipt) {
    return (
      <main id="contenido" className="container shop-empty">
        <h1>Tu solicitud</h1>
        <p role="status">{message}</p>
        <Link href="/carrito">Volver al carrito</Link>
      </main>
    );
  }
  const summary = [
    `Solicitud Zuma ${receipt.number}`,
    ...receipt.lines.map(
      (l) =>
        `${l.productName} · ${l.label} × ${l.quantity} · Bs ${formatBolivianos(BigInt(l.totalCents))}`,
    ),
    `Total: Bs ${formatBolivianos(BigInt(receipt.totalCents))}`,
    "Solicitud registrada; pendiente de confirmación.",
  ].join("\n");
  return (
    <main id="contenido" className="container shop-section">
      <p className="eyebrow">SOLICITUD REGISTRADA</p>
      <h1>
        Ya tenemos tu <em>selección.</em>
      </h1>
      <section className="shop-summary">
        <h2>{receipt.number}</h2>
        {message && <p role="status">{message}</p>}
        <p>
          Estado:{" "}
          {
            {
              pending: "Pendiente de revisión",
              confirmed: "Confirmada",
              dispatched: "Despachada",
              cancelled: "Cancelada",
            }[receipt.status]
          }
        </p>
        {receipt.lines.map((l, i) => (
          <p key={i}>
            {l.productName} · {l.label} × {l.quantity}{" "}
            <strong>Bs {formatBolivianos(BigInt(l.totalCents))}</strong>
          </p>
        ))}
        <p className="shop-price">Bs {formatBolivianos(BigInt(receipt.totalCents))}</p>
        <p>
          {receipt.delivery.name} · {receipt.delivery.instructions}
        </p>
        <p>
          {receipt.payment.name} · {receipt.payment.instructions}
        </p>
        {receipt.payment.qrUrl && (
          <Image
            src={receipt.payment.qrUrl}
            alt="Código QR del método de pago elegido"
            width={240}
            height={240}
            unoptimized
          />
        )}
        <p>
          Esta constancia no es factura ni confirma una venta o pago. Abrir WhatsApp no demuestra
          que el mensaje se haya enviado.
        </p>
        <div className="shop-actions">
          {receipt.whatsapp ? (
            <a
              className="button button-wine"
              href={`https://wa.me/${receipt.whatsapp}?text=${encodeURIComponent(summary)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Continuar por WhatsApp
            </a>
          ) : (
            <p>
              El contacto comercial de WhatsApp está pendiente de configuración. Tu solicitud ya
              está registrada.
            </p>
          )}
          <button
            className="button button-outline"
            onClick={() => {
              void navigator.clipboard
                .writeText(summary)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          >
            {copied ? "Resumen copiado" : "Copiar resumen"}
          </button>
        </div>
        <p className="shop-muted">
          Puedes recuperar esta referencia en este navegador durante 30 días. Reabrir WhatsApp no
          registra otro pedido.
        </p>
      </section>
      <Link href="/catalogo">Volver a la tienda</Link>
    </main>
  );
}
