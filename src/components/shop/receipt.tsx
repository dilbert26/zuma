"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { CART_KEY, RECEIPT_KEY, readCart, readReceipt, cartMatchesReceipt } from "../../lib/cart";
import { setCart } from "./cart-store";
import type { ShopReceipt } from "../../schemas/commerce";
import { formatBolivianos } from "../../services/pricing/money";
import { shopPost } from "../../lib/shop-client";
import { isDemoOrder, DEMO_LABEL } from "../../config/demo-checkout";
export function Receipt() {
  const pendingPrivacy = useRef<string | null>(null),
    lock = useRef(false),
    [busy, setBusy] = useState(false);
  async function receiptAction(
    action: "accept-revision" | "privacy-request",
    extra: Record<string, unknown>,
  ) {
    if (lock.current) {
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const ref = readReceipt(localStorage.getItem(RECEIPT_KEY));
      if (!ref) {
        throw new Error();
      }
      if (action === "accept-revision") {
        setReceipt(
          await shopPost(action, {
            operationId: ref.operationId,
            receiptKey: ref.receiptKey,
            ...extra,
          }),
        );
      } else {
        pendingPrivacy.current ??= crypto.randomUUID();
        await shopPost(action, {
          operationId: ref.operationId,
          receiptKey: ref.receiptKey,
          requestOperationId: pendingPrivacy.current,
          ...extra,
        });
        pendingPrivacy.current = null;
      }
      setMessage(
        action === "accept-revision"
          ? "Aceptación registrada. La solicitud todavía requiere confirmación administrativa"
          : "Solicitud de privacidad registrada. La revocación promocional se aplica de inmediato cuando corresponde",
      );
    } catch {
      setMessage(
        "No se confirmó esta operación. Conserva tu referencia y comprueba nuevamente antes de repetir con otros datos",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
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
    ...(isDemoOrder(receipt.number) ? [DEMO_LABEL] : []),
    `Solicitud Zuma ${receipt.number}`,
    ...receipt.lines.map(
      (l) =>
        `${l.productName} · ${l.label} × ${l.quantity} · Bs ${formatBolivianos(BigInt(l.totalCents))}`,
    ),
    `${receipt.delivery.quoteRequired ? "Subtotal sin envío" : "Importe"}: Bs ${formatBolivianos(BigInt(receipt.totalCents))}`,
    ...(receipt.delivery.quoteRequired
      ? ["Envío y plazo pendientes de cotización y aceptación; no realizar pagos."]
      : []),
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
        {isDemoOrder(receipt.number) && (
          <p className="shop-notice">
            {DEMO_LABEL}. WhatsApp y correo están deshabilitados. La confirmación administrativa es
            únicamente simulada.
          </p>
        )}
        {message && <p role="status">{message}</p>}
        <p>
          Estado:{" "}
          {receipt.stage ??
            {
              pending: "Pendiente de revisión",
              confirmed: "Confirmada",
              dispatched: "Despachada",
              cancelled: "Cancelada",
            }[receipt.status]}
        </p>
        {receipt.lines.map((l, i) => (
          <p key={i}>
            {l.productName} · {l.label} × {l.quantity}{" "}
            <strong>Bs {formatBolivianos(BigInt(l.totalCents))}</strong>
          </p>
        ))}
        <p className="shop-price">Bs {formatBolivianos(BigInt(receipt.totalCents))}</p>
        {receipt.delivery.quoteRequired && (
          <p className="shop-notice">
            Subtotal sin envío. Falta cotizar y aceptar el costo y plazo de entrega; este importe no
            es una solicitud de pago.
          </p>
        )}
        {receipt.revision && !receipt.revision.accepted && receipt.status === "pending" && (
          <div className="shop-notice">
            <p>
              El administrador preparó una revisión. Revisa los artículos, cantidades, entrega y el
              total mostrado. Aceptar no confirma una venta ni realiza un pago.
            </p>
            <button
              className="button button-wine"
              disabled={busy}
              onClick={() =>
                void receiptAction("accept-revision", { revisionId: receipt.revision!.id })
              }
            >
              He revisado y acepto este importe
            </button>
          </div>
        )}
        <p>
          {receipt.delivery.name} · {receipt.delivery.instructions}
        </p>
        {receipt.delivery.leadTime && (
          <p>
            Envío: Bs {formatBolivianos(BigInt(receipt.deliveryCents))} · Plazo:{" "}
            {receipt.delivery.leadTime}
          </p>
        )}
        <p>
          {receipt.payment.name} · {receipt.payment.instructions}
        </p>
        {receipt.paymentEnabled && receipt.payment.qrUrl && (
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
      {receipt.revision !== undefined && !isDemoOrder(receipt.number) && (
        <details className="shop-summary">
          <summary>Privacidad y consentimiento promocional</summary>
          <p>
            Puedes solicitar acceso, corrección o supresión de datos y retirar el consentimiento
            promocional. La retirada no cancela tu solicitud comercial. La atención de otros
            derechos puede requerir verificar tu identidad y las obligaciones legales de
            conservación.
          </p>
          <form
            method="post"
            className="shop-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void receiptAction("privacy-request", {
                kind: String(f.get("kind")),
                request: String(f.get("request") ?? ""),
              });
            }}
          >
            <label>
              Solicitud
              <select name="kind">
                <option value="withdrawal">Retirar consentimiento promocional</option>
                <option value="access">Acceso a mis datos</option>
                <option value="correction">Corregir mis datos</option>
                <option value="deletion">Solicitar supresión</option>
              </select>
            </label>
            <label>
              Detalle (no envíes contraseñas ni documentos completos)
              <textarea name="request" minLength={3} maxLength={2000} required />
            </label>
            <button className="button button-outline" disabled={busy}>
              Registrar solicitud de privacidad
            </button>
          </form>
        </details>
      )}
      <Link href="/catalogo">Volver a la tienda</Link>
    </main>
  );
}
