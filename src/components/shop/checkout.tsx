"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  checkoutSchema,
  type DeliveryMethod,
  type PaymentMethod,
  type ShopQuote,
} from "../../schemas/commerce";
import {
  CART_DAYS,
  RECEIPT_KEY,
  readReceipt,
  cartMatchesReceipt,
  type ReceiptReference,
} from "../../lib/cart";
import { formatBolivianos } from "../../services/pricing/money";
import { useCart, setCart } from "./cart-store";
import { shopPost, ShopRequestError } from "../../lib/shop-client";
import { ZodError } from "zod";
import { DEMO_CUSTOMER, DEMO_LABEL } from "../../config/demo-checkout";
import { BOLIVIA_DEPARTMENTS } from "../../schemas/bolivia";

export function Checkout({
  delivery,
  payment,
  enabled,
  demo = false,
}: {
  delivery: DeliveryMethod[];
  payment: PaymentMethod[];
  enabled: boolean;
  demo?: boolean;
}) {
  const lines = useCart(),
    router = useRouter(),
    [deliveryId, setDelivery] = useState(delivery[0]?.id ?? ""),
    [paymentId, setPayment] = useState(payment[0]?.id ?? ""),
    [quoted, setQuoted] = useState<{ signature: string; quote: ShopQuote | null; error: string }>({
      signature: "",
      quote: null,
      error: "",
    }),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [refresh, setRefresh] = useState(0),
    [message, setMessage] = useState("");
  const saving = useRef(false),
    reference = useRef<ReceiptReference | null>(null),
    intent = useRef<ReturnType<typeof checkoutSchema.parse> | null>(null);
  const signature = JSON.stringify({ lines, deliveryId, paymentId });
  useEffect(() => {
    if (!enabled || !lines.length || !deliveryId || !paymentId) {
      return;
    }
    const controller = new AbortController();
    void shopPost("quote", { lines, deliveryId, paymentId }, controller.signal)
      .then((quote) => setQuoted({ signature, quote, error: "" }))
      .catch((error) => {
        if (!controller.signal.aborted) {
          setQuoted({
            signature,
            quote: null,
            error: error instanceof Error ? error.message : "No se pudo confirmar el resumen",
          });
        }
      });
    return () => controller.abort();
  }, [enabled, lines, deliveryId, paymentId, signature, refresh]);
  const quote = quoted.signature === signature ? quoted.quote : null;
  if (!enabled || !delivery.length || !payment.length) {
    return (
      <main id="contenido" className="container shop-empty">
        <h1>Estamos preparando las solicitudes.</h1>
        <p>
          La tienda aún necesita completar su configuración comercial. No se registrará ningún
          pedido.
        </p>
        <Link href="/carrito">Volver al carrito</Link>
      </main>
    );
  }
  if (!lines.length) {
    return (
      <main id="contenido" className="container shop-empty">
        <h1>Tu carrito está vacío</h1>
        <Link href="/catalogo">Ver catálogo</Link>
        <Link href="/pedido">Recuperar mi última solicitud</Link>
      </main>
    );
  }
  return (
    <main id="contenido" className="container shop-section">
      <p className="eyebrow">CASI TUYO</p>
      <h1>
        Preparemos tu <em>solicitud.</em>
      </h1>
      <p>
        Guardaremos tu solicitud antes de abrir WhatsApp. No representa una venta confirmada ni un
        pago.
      </p>
      <form
        method="post"
        className="shop-checkout-grid"
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving.current || !quote) {
            return;
          }
          saving.current = true;
          setBusy(true);
          setMessage("");
          const form = new FormData(event.currentTarget);
          try {
            const existing = readReceipt(localStorage.getItem(RECEIPT_KEY));
            if (!reference.current && existing?.status === "pending") {
              try {
                const recovered = await shopPost("receipt", {
                  operationId: existing.operationId,
                  receiptKey: existing.receiptKey,
                });
                localStorage.setItem(
                  RECEIPT_KEY,
                  JSON.stringify({ ...existing, status: "registered" }),
                );
                if (cartMatchesReceipt(lines, recovered.lines)) {
                  setCart([]);
                }
                router.push("/pedido");
                return;
              } catch (error) {
                if (!(error instanceof ShopRequestError) || error.status !== 404) {
                  throw error;
                }
                reference.current = existing;
              }
            }
            if (!reference.current) {
              const bytes = crypto.getRandomValues(new Uint8Array(32));
              reference.current = {
                operationId: crypto.randomUUID(),
                receiptKey: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
                expiresAt: Date.now() + CART_DAYS * 86400000,
                status: "pending",
                cart: lines,
              };
            }
            const ref = reference.current;
            if (!intent.current) {
              intent.current = checkoutSchema.parse({
                lines,
                deliveryId,
                paymentId,
                operationId: ref.operationId,
                receiptKey: ref.receiptKey,
                quoteSha256: quote.sha256,
                customer: {
                  name: String(form.get("name") ?? ""),
                  phone: String(form.get("phone") ?? ""),
                  email: String(form.get("email") ?? ""),
                  address: String(form.get("address") ?? ""),
                  city: String(form.get("city") ?? ""),
                  notes: String(form.get("notes") ?? ""),
                },
                acceptPolicies: form.has("acceptPolicies"),
                promotionalConsent: form.has("promotionalConsent"),
                ...(!demo
                  ? { country: "BO", department: String(form.get("department") ?? "") }
                  : {}),
              });
            }
            setLocked(true);
            localStorage.setItem(RECEIPT_KEY, JSON.stringify(ref));
            const registered = await shopPost("checkout", intent.current);
            try {
              localStorage.setItem(RECEIPT_KEY, JSON.stringify({ ...ref, status: "registered" }));
              if (cartMatchesReceipt(lines, registered.lines)) {
                setCart([]);
              }
            } catch {
              setMessage(
                `La solicitud ${registered.number} ya está registrada. El navegador no pudo actualizar el carrito. Conserva la referencia y comprueba tu última solicitud antes de volver a comprar`,
              );
              return;
            }
            router.push("/pedido");
          } catch (error) {
            if (
              reference.current &&
              error instanceof ShopRequestError &&
              [400, 404, 409].includes(error.status)
            ) {
              const ref = reference.current;
              try {
                const recovered = await shopPost("receipt", {
                  operationId: ref.operationId,
                  receiptKey: ref.receiptKey,
                });
                localStorage.setItem(RECEIPT_KEY, JSON.stringify({ ...ref, status: "registered" }));
                if (cartMatchesReceipt(lines, recovered.lines)) {
                  setCart([]);
                }
                router.push("/pedido");
                return;
              } catch (recovery) {
                if (recovery instanceof ShopRequestError && recovery.status === 404) {
                  intent.current = null;
                  setLocked(false);
                  setRefresh((n) => n + 1);
                }
              }
            }
            setMessage(
              error instanceof ZodError
                ? intent.current
                  ? "No se confirmó la respuesta. Recupera tu última solicitud antes de reintentar"
                  : "Revisa los datos obligatorios antes de enviar"
                : error instanceof Error
                  ? error.message
                  : "No se confirmó la solicitud. Conserva tu carrito y comprueba su estado",
            );
          } finally {
            saving.current = false;
            setBusy(false);
          }
        }}
      >
        <div>
          <fieldset disabled={busy || locked} className="shop-form">
            <legend>{demo ? DEMO_LABEL : "Tus datos"}</legend>
            {!demo && (
              <p>
                Entregas exclusivamente en Bolivia · precios en bolivianos (BOB). Primero
                registramos la solicitud y cotizamos costo y plazo; no pagues hasta aceptar el
                importe final.
              </p>
            )}
            {demo && (
              <p>
                Solo datos sintéticos predefinidos. No introduzcas información personal. No se
                enviarán mensajes ni se realizarán pagos o entregas.
              </p>
            )}
            <label>
              Nombre
              <input
                name="name"
                autoComplete={demo ? "off" : "name"}
                required
                maxLength={160}
                defaultValue={demo ? DEMO_CUSTOMER.name : undefined}
                readOnly={demo}
              />
            </label>
            <label>
              WhatsApp con código de país
              <input
                name="phone"
                defaultValue={demo ? DEMO_CUSTOMER.phone : undefined}
                readOnly={demo}
                type="tel"
                autoComplete="tel"
                placeholder="Incluye el código de país"
                required
                pattern="\+?[1-9][0-9]{7,14}"
                maxLength={16}
              />
            </label>
            <label>
              Correo electrónico (opcional)
              <input
                name="email"
                type="email"
                autoComplete={demo ? "off" : "email"}
                maxLength={254}
                defaultValue={demo ? DEMO_CUSTOMER.email : undefined}
                readOnly={demo}
              />
            </label>
            <label>
              Forma de entrega
              <select value={deliveryId} onChange={(e) => setDelivery(e.target.value)}>
                {delivery.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ·{" "}
                    {m.quoteRequired
                      ? "Costo y plazo a cotizar"
                      : `Bs ${formatBolivianos(BigInt(m.feeCents))}`}
                  </option>
                ))}
              </select>
            </label>
            <p>{delivery.find((m) => m.id === deliveryId)?.instructions}</p>
            <label>
              Dirección de entrega
              <input
                name="address"
                defaultValue={demo ? DEMO_CUSTOMER.address : undefined}
                readOnly={demo}
                autoComplete="street-address"
                required={quote?.delivery.kind === "delivery"}
                maxLength={1000}
              />
            </label>
            <label>
              Ciudad o zona
              <input
                name="city"
                defaultValue={demo ? DEMO_CUSTOMER.city : undefined}
                readOnly={demo}
                autoComplete="address-level2"
                required={quote?.delivery.kind === "delivery"}
                maxLength={120}
              />
            </label>
            {!demo && (
              <label>
                Departamento de Bolivia
                <select name="department" required defaultValue="">
                  <option value="" disabled>
                    Selecciona el departamento
                  </option>
                  {BOLIVIA_DEPARTMENTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Indicaciones adicionales
              <textarea
                name="notes"
                maxLength={2000}
                rows={3}
                defaultValue={demo ? DEMO_CUSTOMER.notes : undefined}
                readOnly={demo}
              />
            </label>
            <label>
              Método de pago
              <select value={paymentId} onChange={(e) => setPayment(e.target.value)}>
                {payment.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <p>{payment.find((m) => m.id === paymentId)?.instructions}</p>
            <p className="shop-muted">
              Seleccionar un método no confirma un pago. El administrador verificará su recepción.
            </p>
          </fieldset>
          <fieldset className="shop-form" disabled={busy || locked}>
            <legend>Privacidad y condiciones</legend>
            <p>
              Usaremos tus datos para atender esta solicitud y coordinar la compra. Consulta la{" "}
              <Link href="/politicas/privacidad" target="_blank">
                Política de Privacidad
              </Link>
              .
            </p>
            <label className="shop-checkbox" key={quote?.sha256 ?? "pending"}>
              <input name="acceptPolicies" type="checkbox" required />
              {demo ? (
                "He leído el aviso de demostración, sin efectos comerciales."
              ) : (
                <>
                  He leído y acepto las{" "}
                  <Link href="/politicas/condiciones" target="_blank">
                    condiciones de compra
                  </Link>{" "}
                  y las políticas vigentes.
                </>
              )}
            </label>
            <label className="shop-checkbox">
              <input name="promotionalConsent" type="checkbox" disabled={demo} />
              Quiero recibir novedades y promociones. Es opcional.
            </label>
          </fieldset>
        </div>
        <aside className="shop-summary">
          <h2>Tu resumen</h2>
          {quote ? (
            <>
              {quote.lines.map((l) => (
                <div className="shop-summary-line" key={l.variantId}>
                  <span>
                    {l.productName} · {l.label} × {l.quantity}
                  </span>
                  <strong>Bs {formatBolivianos(BigInt(l.totalCents))}</strong>
                </div>
              ))}
              <p>
                Subtotal <strong>Bs {formatBolivianos(BigInt(quote.subtotalCents))}</strong>
              </p>
              <p>
                Entrega{" "}
                <strong>
                  {quote.delivery.quoteRequired
                    ? "Costo y plazo pendientes de cotización y aceptación"
                    : `Bs ${formatBolivianos(BigInt(quote.deliveryCents))}`}
                </strong>
              </p>
              <p className="shop-price">
                {quote.delivery.quoteRequired ? "Subtotal sin envío" : "Total"} · Bs{" "}
                {formatBolivianos(BigInt(quote.totalCents))}
              </p>
              <p className="shop-muted">
                Se verificará nuevamente al guardar. No reservamos stock hasta la confirmación
                administrativa.
              </p>
            </>
          ) : (
            <p role="status">
              {quoted.signature === signature
                ? quoted.error
                : "Verificando precios y disponibilidad…"}
            </p>
          )}
          <button className="button button-wine" disabled={busy || !quote}>
            {busy ? "Registrando…" : "Registrar mi solicitud"}
          </button>
          <p role="alert">{message}</p>
          {locked && <Link href="/pedido">Comprobar si mi solicitud ya existe</Link>}
          <Link href="/carrito">Volver al carrito</Link>
        </aside>
      </form>
    </main>
  );
}
