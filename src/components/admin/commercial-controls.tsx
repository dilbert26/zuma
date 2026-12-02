"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost, financialCommand } from "../../lib/admin-command";
import { promotionSchema, type PricingCampaign } from "../../schemas/promotions";
import type { AdministrativeOrder } from "../../repositories/commerce";
import { parseBolivianos, formatBolivianos } from "../../services/pricing/money";

function useAction() {
  const router = useRouter(),
    lock = useRef(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  return {
    busy,
    message,
    run: async (work: () => Promise<unknown>) => {
      if (lock.current) {
        return;
      }
      lock.current = true;
      setBusy(true);
      setMessage("");
      try {
        await work();
        setMessage("Operación registrada. Revisa los datos actualizados");
        router.refresh();
      } catch {
        setMessage(
          "No se confirmó la operación. Revisa los campos y tu sesión; conserva los mismos datos al reintentar si perdiste la respuesta",
        );
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
  };
}
type TargetOption = { id: string; name: string; kind: "product" | "variant" };
export function PromotionEditor({
  campaign,
  options,
}: {
  campaign?: PricingCampaign;
  options: TargetOption[];
}) {
  const action = useAction(),
    operation = useRef<string | null>(null),
    [kind, setKind] = useState(campaign?.kind ?? "percentage"),
    [id, setId] = useState(() => campaign?.id ?? crypto.randomUUID());
  const [targets, setTargets] = useState<{ productId: string | null; variantId: string | null }[]>([
    ...(campaign?.productIds.map((productId) => ({ productId, variantId: null })) ?? []),
    ...(campaign?.variantIds.map((variantId) => ({ productId: null, variantId })) ?? []),
  ]);
  const local = (v: Date) => {
    const date = new Date(v);
    return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  return (
    <form
      method="post"
      className="admin-form admin-card"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget,
          f = new FormData(form);
        void action.run(async () => {
          operation.current ??= crypto.randomUUID();
          const input = promotionSchema.parse({
            id,
            operationId: operation.current,
            expectedVersion: campaign?.version ?? 0,
            name: String(f.get("name") ?? ""),
            kind,
            value:
              kind === "percentage"
                ? String(f.get("value") ?? "")
                : parseBolivianos(String(f.get("value") ?? "")).toString(),
            startsAt: new Date(String(f.get("start"))).toISOString(),
            endsAt: new Date(String(f.get("end"))).toISOString(),
            perOrderLimit: Number(f.get("perOrder")),
            unitLimit: Number(f.get("limit")),
            isActive: f.has("active"),
            targets,
          });
          await adminPost("promotion", input);
          operation.current = null;
          if (!campaign) {
            setId(crypto.randomUUID());
            setTargets([]);
            form.reset();
          }
        });
      }}
    >
      <fieldset disabled={action.busy} className="admin-form-lock">
        <label>
          Nombre de campaña
          <input name="name" maxLength={160} required defaultValue={campaign?.name} />
        </label>
        <label>
          Tipo
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="percentage">Descuento porcentual</option>
            <option value="special">Precio especial por unidad</option>
          </select>
        </label>
        <label>
          {kind === "percentage" ? "Porcentaje (1–99)" : "Precio especial (Bs)"}
          <input
            key={kind}
            name="value"
            inputMode="decimal"
            required
            defaultValue={
              campaign
                ? campaign.kind === "percentage"
                  ? campaign.value
                  : formatBolivianos(BigInt(campaign.value))
                : ""
            }
          />
        </label>
        <label>
          Inicio (hora de este dispositivo)
          <input
            type="datetime-local"
            name="start"
            required
            defaultValue={campaign && local(campaign.startsAt)}
          />
        </label>
        <label>
          Fin exclusivo (hora de este dispositivo)
          <input
            type="datetime-local"
            name="end"
            required
            defaultValue={campaign && local(campaign.endsAt)}
          />
        </label>
        <label>
          Unidades máximas por solicitud
          <input
            type="number"
            name="perOrder"
            min={1}
            max={4950}
            required
            defaultValue={campaign?.perOrderLimit ?? 1}
          />
        </label>
        <label>
          Cupo total de campaña
          <input
            type="number"
            name="limit"
            min={Math.max(1, campaign?.unitsConsumed ?? 0)}
            max={1000000}
            required
            defaultValue={campaign?.unitLimit ?? 10}
          />
        </label>
        <label className="admin-checkbox">
          <input type="checkbox" name="active" defaultChecked={campaign?.isActive} />
          Activa durante su vigencia
        </label>
        <label>
          Añadir producto completo o variante
          <select
            value=""
            onChange={(e) => {
              const option = options.find((o) => o.kind + ":" + o.id === e.target.value);
              if (!option) {
                return;
              }
              const target = {
                productId: option.kind === "product" ? option.id : null,
                variantId: option.kind === "variant" ? option.id : null,
              };
              if (
                !targets.some(
                  (t) => t.productId === target.productId && t.variantId === target.variantId,
                ) &&
                targets.length < 100
              ) {
                setTargets([...targets, target]);
              }
            }}
          >
            <option value="">Selecciona del resultado de búsqueda</option>
            {options.map((o) => (
              <option key={o.kind + o.id} value={o.kind + ":" + o.id}>
                {o.kind === "product" ? "Producto" : "Variante"}: {o.name}
              </option>
            ))}
          </select>
        </label>
        <ul>
          {targets.map((t, i) => (
            <li key={t.productId ?? t.variantId}>
              {options.find((o) => o.id === (t.productId ?? t.variantId))?.name ??
                (t.productId
                  ? "Producto vinculado fuera del filtro"
                  : "Variante vinculada fuera del filtro")}{" "}
              <button type="button" onClick={() => setTargets(targets.filter((_, n) => n !== i))}>
                Quitar
              </button>
            </li>
          ))}
        </ul>
        <p>
          Cupo consumido: {campaign?.unitsConsumed ?? 0}. Se consume al confirmar, no al registrar
          la solicitud. Las unidades que exceden el límite de descuento mantienen el precio normal.
          No se acumulan campañas sobre una misma línea.
        </p>
        <button className="admin-button">Guardar campaña</button>
      </fieldset>
      <p role="status">{action.message}</p>
    </form>
  );
}
export function OrderRevisionEditor({ order }: { order: AdministrativeOrder }) {
  const action = useAction();
  if (order.status !== "pending") {
    return null;
  }
  return (
    <section className="admin-card">
      <h2>Revisión antes de confirmar</h2>
      <p>
        Modifica cantidades o actualiza los precios vigentes. La propuesta original permanece en el
        historial. La nueva revisión exige aceptación expresa del cliente antes de reservar
        inventario.
      </p>
      <form
        method="post"
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void action.run(() =>
            financialCommand("order-revision", order.id, {
              orderId: order.id,
              deliveryId: order.deliveryId,
              paymentId: order.paymentId,
              lines: order.lines
                .map((l) => ({ variantId: l.variantId, quantity: Number(f.get(l.variantId)) }))
                .filter((l) => l.quantity > 0),
              reason: String(f.get("reason") ?? ""),
              shipping: {
                feeCents: parseBolivianos(String(f.get("shippingFee") ?? "")).toString(),
                leadTime: String(f.get("leadTime") ?? ""),
              },
            }),
          );
        }}
      >
        <fieldset disabled={action.busy} className="admin-form-lock">
          {order.lines.map((l) => (
            <label key={l.variantId}>
              {l.productName} · {l.label}
              <input
                type="number"
                name={l.variantId}
                min={0}
                max={99}
                defaultValue={l.quantity}
                required
              />
            </label>
          ))}
          <p>
            Usa cero para quitar un artículo; conserva al menos uno. Esta revisión mantiene los
            métodos de entrega y pago seleccionados.
          </p>
          <label>
            Motivo
            <textarea name="reason" minLength={3} maxLength={2000} required />
          </label>
          <label>
            Costo de envío cotizado (Bs)
            <input
              name="shippingFee"
              inputMode="decimal"
              required
              defaultValue={
                order.delivery.quoteRequired === false
                  ? formatBolivianos(BigInt(order.deliveryCents))
                  : ""
              }
            />
          </label>
          <label>
            Plazo y condiciones de entrega cotizados
            <textarea
              name="leadTime"
              maxLength={300}
              minLength={3}
              required
              defaultValue={order.delivery.leadTime ?? ""}
            />
          </label>
          <p>
            El cliente debe aceptar expresamente este costo, plazo e importe final desde su
            constancia o mediante un acuerdo documentado. No solicites el pago antes de esa
            aceptación.
          </p>
          <button className="admin-button">Preparar revisión con precios actuales</button>
        </fieldset>
      </form>
      {order.revision && !order.revision.acceptedAt && (
        <form
          method="post"
          className="admin-form"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void action.run(() =>
              financialCommand("revision-acceptance", order.id, {
                orderId: order.id,
                revisionId: order.revision!.id,
                agreement: String(f.get("agreement") ?? ""),
              }),
            );
          }}
        >
          <p className="admin-notice">
            La revisión actual todavía no fue aceptada. El cliente puede aceptarla desde su
            constancia, o puedes registrar el acuerdo que ya te comunicó.
          </p>
          <label>
            Acuerdo de aceptación comunicado
            <textarea name="agreement" minLength={3} maxLength={2000} required />
          </label>
          <button className="admin-button" disabled={action.busy}>
            Registrar aceptación ya recibida
          </button>
        </form>
      )}
      <p role="status">{action.message}</p>
    </section>
  );
}
export function PrivacyResolution({ id }: { id: string }) {
  const action = useAction(),
    operation = useRef<string | null>(null);
  return (
    <form
      method="post"
      className="admin-form"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        void action.run(async () => {
          operation.current ??= crypto.randomUUID();
          await adminPost("privacy-resolution", {
            id,
            operationId: operation.current,
            resolution: String(f.get("resolution") ?? ""),
          });
          operation.current = null;
        });
      }}
    >
      <label>
        Actuación y respuesta comunicada
        <textarea name="resolution" minLength={3} maxLength={2000} required />
      </label>
      <button className="admin-button" disabled={action.busy}>
        Registrar atención
      </button>
      <p role="status">{action.message}</p>
    </form>
  );
}
export function AdministrativePrivacyRecording({ orderId }: { orderId: string }) {
  const action = useAction(),
    operation = useRef<string | null>(null);
  return (
    <details className="admin-card">
      <summary>Registrar una solicitud de privacidad comunicada por el cliente</summary>
      <p>
        Verifica la identidad por un canal apropiado. No registres documentos completos ni
        credenciales. La revocación promocional se aplica de inmediato; los demás derechos se
        atienden desde Privacidad.
      </p>
      <form
        method="post"
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void action.run(async () => {
            operation.current ??= crypto.randomUUID();
            await adminPost("privacy-recording", {
              orderId,
              operationId: operation.current,
              kind: String(f.get("kind")),
              request: String(f.get("request") ?? ""),
            });
            operation.current = null;
          });
        }}
      >
        <label>
          Tipo
          <select name="kind">
            <option value="withdrawal">Retirada del consentimiento promocional</option>
            <option value="access">Acceso</option>
            <option value="correction">Corrección</option>
            <option value="deletion">Supresión</option>
          </select>
        </label>
        <label>
          Solicitud comunicada
          <textarea name="request" minLength={3} maxLength={2000} required />
        </label>
        <button className="admin-button" disabled={action.busy}>
          Registrar solicitud
        </button>
        <p role="status">{action.message}</p>
      </form>
    </details>
  );
}
export function NotificationRetry({ orderId, enabled }: { orderId: string; enabled: boolean }) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    lock = useRef(false);
  return (
    <div className="admin-card">
      <h2>Aviso por correo</h2>
      <p>
        El pedido se registra aunque el correo falle. Aceptación por el proveedor no demuestra
        entrega final en la bandeja de entrada.
      </p>
      <button
        className="admin-button"
        disabled={!enabled || busy}
        onClick={async () => {
          if (lock.current) {
            return;
          }
          lock.current = true;
          setBusy(true);
          try {
            const result = await adminPost("notification-retry", { orderId });
            setMessage(
              (
                {
                  accepted: "El proveedor aceptó el aviso. No se confirma su entrega final",
                  busy: "Hay un intento en curso; espera y consulta nuevamente",
                  expired:
                    "Se agotó la ventana segura de reintentos. Revisa el proveedor antes de coordinar otro aviso",
                  failed: "No se confirmó el envío; el pedido sigue registrado",
                  uncertain:
                    "El resultado no se pudo confirmar. No generes otro aviso sin revisar su estado",
                  unavailable: "Proveedor no configurado",
                } as Record<string, string>
              )[result.outcome] ?? "No se confirmó el resultado",
            );
          } catch {
            setMessage("No se pudo comprobar el aviso. El pedido permanece registrado");
          } finally {
            lock.current = false;
            setBusy(false);
          }
        }}
      >
        {busy ? "Comprobando…" : "Comprobar o reintentar aviso"}
      </button>
      {!enabled && (
        <p>Correo desactivado: falta configurar y verificar un proveedor y remitente.</p>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
