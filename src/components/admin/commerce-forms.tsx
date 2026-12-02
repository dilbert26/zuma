"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost, financialCommand } from "../../lib/admin-command";
import {
  shopConfigurationSchema,
  deliveryMethodSchema,
  paymentMethodSchema,
  policyDraftSchema,
  type ShopConfiguration,
  type DeliveryMethod,
  type PaymentMethod,
} from "../../schemas/commerce";
import type { AdministrativeOrder, InventoryRow, OrderListRow } from "../../repositories/commerce";
import { formatBolivianos, parseBolivianos } from "../../services/pricing/money";
import Link from "next/link";
import { ZodError } from "zod";
import { orderStatusLabels } from "../../config/commerce-labels";
import { isDemoOrder, DEMO_LABEL } from "../../config/demo-checkout";
import { commercialStage, paymentAllowed } from "../../services/commerce/bolivia";

function useCommand() {
  const router = useRouter(),
    saving = useRef(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  return {
    busy,
    message,
    run: async (work: () => Promise<unknown>) => {
      if (saving.current) {
        return;
      }
      saving.current = true;
      setBusy(true);
      setMessage("");
      try {
        const result = await work();
        setMessage(
          result && typeof result === "object" && "recovered" in result && result.recovered
            ? "La operación anterior ya estaba registrada. Revisa los datos actualizados antes de otra acción"
            : "Operación registrada correctamente",
        );
        router.refresh();
      } catch (error) {
        setMessage(
          error instanceof ZodError
            ? "Revisa los campos obligatorios y los límites indicados"
            : error instanceof Error
              ? error.message.slice(0, 500)
              : "No se confirmó la operación. Revisa su estado antes de reintentar",
        );
      } finally {
        saving.current = false;
        setBusy(false);
      }
    },
  };
}
const text = (form: FormData, key: string) => String(form.get(key) ?? "");
export function InventoryManager({ rows }: { rows: InventoryRow[] }) {
  const [selected, setSelected] = useState(rows[0]?.id ?? ""),
    command = useCommand(),
    row = rows.find((r) => r.id === selected);
  return (
    <>
      <div className="admin-card">
        <h2>Registrar un movimiento</h2>
        <p>
          La reserva no es una salida física. Los ajustes no pueden reducir existencias por debajo
          de las unidades reservadas.
        </p>
        <form
          method="post"
          className="admin-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void command.run(async () => {
              const parsed = {
                variantId: selected,
                kind: text(data, "kind"),
                quantity: Number(text(data, "quantity")),
                minimum: Number(text(data, "minimum")),
                reason: text(data, "reason"),
              };
              return financialCommand("inventory", selected, parsed);
            });
          }}
        >
          <fieldset disabled={command.busy} className="admin-fields admin-form-lock">
            <label>
              Variante
              <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                {rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.product} · {r.label} · {r.sku}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Operación
              <select name="kind">
                <option value="entry">Entrada de mercadería</option>
                <option value="exit">Salida manual</option>
                <option value="adjustment">Ajuste a cantidad física</option>
              </select>
            </label>
            <label>
              Cantidad
              <input type="number" name="quantity" min={0} max={1000000} required />
            </label>
            <label>
              Mínimo de alerta
              <input
                key={selected + ":" + row?.minimum}
                type="number"
                name="minimum"
                min={0}
                max={1000000}
                defaultValue={row?.minimum ?? 0}
                required
              />
            </label>
            <label className="admin-wide">
              Motivo obligatorio
              <textarea name="reason" minLength={3} maxLength={1000} required />
            </label>
          </fieldset>
          <button className="admin-button" disabled={command.busy || !row}>
            Registrar movimiento
          </button>
          <p role="status">{command.message}</p>
        </form>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <caption>Existencias por variante · hasta 100 variantes por página</caption>
          <thead>
            <tr>
              <th>Producto</th>
              <th>Código</th>
              <th>Física</th>
              <th>Reservada</th>
              <th>Disponible</th>
              <th>Alerta</th>
              <th>Historial</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.product}
                  <small>
                    {r.label} · {r.mode === "stock" ? "Stock" : "Por encargo"}
                  </small>
                </td>
                <td>{r.sku}</td>
                <td>{r.physical}</td>
                <td>{r.reserved}</td>
                <td>{r.available}</td>
                <td>{r.available <= r.minimum ? "Inventario bajo" : "—"}</td>
                <td>
                  <Link href={`/admin/inventario/${r.id}`}>Ver movimientos</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
export function OrdersList({ orders }: { orders: OrderListRow[] }) {
  const [search, setSearch] = useState("");
  const filtered = orders.filter((o) =>
    `${o.number} ${o.name}`.toLocaleLowerCase("es").includes(search.toLocaleLowerCase("es")),
  );
  return (
    <>
      <label className="admin-search">
        Filtrar esta página
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Referencia o nombre"
          maxLength={100}
        />
      </label>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Solicitud</th>
              <th>Cliente</th>
              <th>Estado</th>
              <th>Total</th>
              <th>Pago recibido</th>
              <th>Revisión</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((o) => (
              <tr key={o.id}>
                <td>
                  <Link href={`/admin/pedidos/${o.id}`}>{o.number}</Link>
                  <small>{new Date(o.createdAt).toLocaleString("es-BO")}</small>
                </td>
                <td>{o.name}</td>
                <td>
                  {orderStatusLabels[o.status]}
                  {isDemoOrder(o.number) && <small>DATOS DE PRUEBA</small>}
                </td>
                <td>Bs {formatBolivianos(BigInt(o.totalCents))}</td>
                <td>Bs {formatBolivianos(BigInt(o.paidCents))}</td>
                <td>{o.reviewedAt ? "Revisada" : "Nueva"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filtered.length && <p className="admin-notice">No hay solicitudes con ese filtro.</p>}
      </div>
    </>
  );
}
export function OrderControls({
  order,
  methods,
}: {
  order: AdministrativeOrder;
  methods: PaymentMethod[];
}) {
  const command = useCommand(),
    payment = useCommand();
  return (
    <div className="admin-grid">
      <section className="admin-card">
        <h2>Atender solicitud</h2>
        <p>Estado comercial: {commercialStage(order)}</p>
        {order.fulfillmentAvailable && !isDemoOrder(order.number) && (
          <form
            method="post"
            className="admin-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void command.run(() =>
                financialCommand("fulfillment", order.id, {
                  orderId: order.id,
                  action: text(f, "stage"),
                  note: text(f, "reason"),
                }),
              );
            }}
          >
            <fieldset disabled={command.busy} className="admin-form-lock">
              <label>
                Seguimiento operativo
                <select name="stage">
                  <option value="payment_review">Pago en revisión (sin acreditar dinero)</option>
                  <option value="preparing">Preparación (requiere pago verificado)</option>
                  <option value="delivered">Entregado (requiere envío previo)</option>
                </select>
              </label>
              <label>
                Evidencia o motivo
                <textarea name="reason" minLength={3} maxLength={1000} required />
              </label>
              <button className="admin-button">Registrar seguimiento</button>
            </fieldset>
          </form>
        )}
        {isDemoOrder(order.number) && (
          <p className="admin-notice">
            {DEMO_LABEL}. Confirmar no modifica existencias. Los pagos y despachos están bloqueados.
          </p>
        )}
        <form
          method="post"
          className="admin-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void command.run(() => {
              const value = {
                orderId: order.id,
                action: text(form, "action"),
                note: text(form, "note"),
              };
              return financialCommand("order", order.id, value);
            });
          }}
        >
          <fieldset disabled={command.busy} className="admin-form-lock">
            <label>
              Acción
              <select name="action">
                <option value="review">Marcar revisada</option>
                <option value="note">Registrar observación o acuerdo</option>
                {order.status === "pending" && (
                  <option value="confirm">
                    {isDemoOrder(order.number)
                      ? "Confirmar simulación sin reservar"
                      : "Confirmar y reservar inventario"}
                  </option>
                )}
                {order.status === "confirmed" && !isDemoOrder(order.number) && (
                  <option value="dispatch">Despachar: registrar salida física</option>
                )}
                {["pending", "confirmed"].includes(order.status) && (
                  <option value="cancel">
                    {isDemoOrder(order.number)
                      ? "Cancelar simulación"
                      : "Cancelar y liberar reservas"}
                  </option>
                )}
              </select>
            </label>
            <label>
              Motivo o acuerdo registrado
              <textarea name="note" minLength={3} maxLength={2000} required />
            </label>
          </fieldset>
          <button className="admin-button" disabled={command.busy}>
            Registrar acción
          </button>
          <p role="status">{command.message}</p>
        </form>
      </section>
      <section className="admin-card">
        <h2>Confirmar pago manual</h2>
        <p>
          Seleccionar un método en el checkout no confirma un pago. Registra solo importes cuya
          recepción hayas verificado.
        </p>
        <p>
          Recibido: Bs {formatBolivianos(BigInt(order.paidCents))} · Pendiente: Bs{" "}
          {formatBolivianos(BigInt(order.totalCents) - BigInt(order.paidCents))}
        </p>
        {order.status === "cancelled" && BigInt(order.paidCents) > BigInt(0) && (
          <p className="admin-notice">
            Pedido cancelado con pagos registrados. Coordina el reembolso; no se ha efectuado
            automáticamente.
          </p>
        )}
        <form
          method="post"
          className="admin-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void payment.run(() => {
              const value = {
                orderId: order.id,
                methodId: text(form, "methodId"),
                amountCents: parseBolivianos(text(form, "amount")).toString(),
                reference: text(form, "reference"),
              };
              return financialCommand("payment-confirmation", order.id, value);
            });
          }}
        >
          <fieldset
            disabled={
              isDemoOrder(order.number) ||
              payment.busy ||
              !paymentAllowed(order) ||
              order.paidCents === order.totalCents
            }
            className="admin-form-lock"
          >
            <label>
              Método verificado
              <select name="methodId" defaultValue={order.paymentId}>
                {methods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Importe recibido (Bs)
              <input name="amount" inputMode="decimal" required placeholder="0.00" />
            </label>
            <label>
              Referencia bancaria única (banco y número de operación)
              <input name="reference" maxLength={500} required />
            </label>
            <button className="admin-button">Confirmar pago recibido</button>
          </fieldset>
          <p role="status">{payment.message}</p>
        </form>
      </section>
    </div>
  );
}
export function BusinessConfiguration({ initial }: { initial: ShopConfiguration }) {
  const command = useCommand();
  return (
    <form
      method="post"
      className="admin-form admin-card"
      key={JSON.stringify(initial)}
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        void command.run(() =>
          adminPost(
            "configuration",
            shopConfigurationSchema.parse({
              name: text(f, "name"),
              whatsapp: text(f, "whatsapp"),
              contactEmail: text(f, "contactEmail"),
              city: text(f, "city"),
              checkoutEnabled: f.has("checkoutEnabled"),
              announcement: text(f, "announcement"),
              heroTitle: text(f, "heroTitle"),
              heroText: text(f, "heroText"),
            }),
          ),
        );
      }}
    >
      <h2>Datos comerciales y portada</h2>
      <fieldset disabled={command.busy} className="admin-fields admin-form-lock">
        <label>
          Nombre comercial
          <input name="name" defaultValue={initial.name} maxLength={120} required />
        </label>
        <label>
          WhatsApp: código de país y número, solo dígitos
          <input
            name="whatsapp"
            defaultValue={initial.whatsapp}
            pattern="[1-9][0-9]{7,14}"
            maxLength={15}
          />
        </label>
        <label>
          Correo comercial
          <input
            name="contactEmail"
            type="email"
            defaultValue={initial.contactEmail}
            maxLength={254}
          />
        </label>
        <label>
          Ciudad
          <input name="city" defaultValue={initial.city} maxLength={120} />
        </label>
        <label className="admin-wide">
          Anuncio público
          <input name="announcement" defaultValue={initial.announcement} maxLength={300} />
        </label>
        <label className="admin-wide">
          Título de portada
          <input name="heroTitle" defaultValue={initial.heroTitle} maxLength={160} required />
        </label>
        <label className="admin-wide">
          Descripción de portada
          <textarea name="heroText" defaultValue={initial.heroText} maxLength={600} />
        </label>
        <label className="admin-wide">
          <span>
            <input
              name="checkoutEnabled"
              type="checkbox"
              defaultChecked={initial.checkoutEnabled}
            />{" "}
            Habilitar registro de solicitudes
          </span>
          <small>
            Requiere datos reales del vendedor, productos aprobados, pagos QR/transferencia,
            entregas, políticas y activación técnica expresa. No habilita cobros automáticos.
          </small>
        </label>
      </fieldset>
      <button className="admin-button" disabled={command.busy}>
        Guardar configuración
      </button>
      <p role="status">{command.message}</p>
    </form>
  );
}
export function DeliveryForm({ method }: { method?: DeliveryMethod }) {
  const command = useCommand(),
    id = useRef<string | null>(method?.id ?? null);
  return (
    <form
      method="post"
      className="admin-form admin-card"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        void command.run(() => {
          id.current ??= crypto.randomUUID();
          return adminPost(
            "delivery",
            deliveryMethodSchema.parse({
              id: id.current,
              name: text(f, "name"),
              kind: text(f, "kind"),
              instructions: text(f, "instructions"),
              feeCents: parseBolivianos(text(f, "fee")).toString(),
              isActive: f.has("active"),
            }),
          );
        });
      }}
    >
      <h2>{method ? "Editar entrega" : "Nueva opción de entrega"}</h2>
      <fieldset disabled={command.busy} className="admin-form-lock">
        <label>
          Nombre
          <input name="name" defaultValue={method?.name} required maxLength={120} />
        </label>
        <label>
          Modalidad
          <select name="kind" defaultValue={method?.kind ?? "delivery"}>
            <option value="delivery">Entrega a domicilio</option>
          </select>
        </label>
        <label>
          Envío nacional a cotizar
          <input name="fee" type="hidden" value="0.00" />
          <small>
            El costo y plazo reales se proponen en cada pedido y requieren aceptación expresa. Este
            cero técnico no es una tarifa gratuita.
          </small>
        </label>
        <label>
          Zona, lugar o instrucciones
          <textarea
            name="instructions"
            defaultValue={method?.instructions}
            required
            maxLength={2000}
          />
        </label>
        <label>
          <input name="active" type="checkbox" defaultChecked={method?.isActive ?? false} />{" "}
          Disponible en checkout
        </label>
      </fieldset>
      <button className="admin-button" disabled={command.busy}>
        Guardar entrega
      </button>
      <p role="status">{command.message}</p>
    </form>
  );
}
export function PaymentMethodForm({ method }: { method?: PaymentMethod }) {
  const command = useCommand(),
    id = useRef<string | null>(method?.id ?? null);
  return (
    <form
      method="post"
      className="admin-form admin-card"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        void command.run(() => {
          id.current ??= crypto.randomUUID();
          return adminPost(
            "payment",
            paymentMethodSchema.parse({
              id: id.current,
              name: text(f, "name"),
              kind: text(f, "kind"),
              instructions: text(f, "instructions"),
              qrUrl: text(f, "qrUrl") || null,
              isActive: f.has("active"),
            }),
          );
        });
      }}
    >
      <h2>{method ? "Editar pago" : "Nuevo método de pago"}</h2>
      <fieldset disabled={command.busy} className="admin-form-lock">
        <label>
          Nombre
          <input name="name" defaultValue={method?.name} required maxLength={120} />
        </label>
        <label>
          Modalidad
          <select name="kind" defaultValue={method?.kind ?? "transfer"}>
            <option value="transfer">Transferencia bancaria</option>
            <option value="qr">QR manual</option>
          </select>
        </label>
        <label>
          Datos e instrucciones públicos
          <textarea
            name="instructions"
            defaultValue={method?.instructions}
            required
            maxLength={4000}
          />
        </label>
        <p>
          No introduzcas contraseñas ni claves de banca. Estos datos serán visibles para quien elija
          este método.
        </p>
        <label>
          Imagen HTTPS del QR, si corresponde
          <input type="url" name="qrUrl" defaultValue={method?.qrUrl ?? ""} maxLength={2048} />
        </label>
        <label>
          <input type="checkbox" name="active" defaultChecked={method?.isActive ?? false} />{" "}
          Disponible en checkout
        </label>
      </fieldset>
      <button className="admin-button" disabled={command.busy}>
        Guardar método
      </button>
      <p role="status">{command.message}</p>
    </form>
  );
}
export function PolicyEditor({
  policy,
}: {
  policy?: {
    id: string;
    slug: string;
    title: string;
    draft: string;
    version: number;
    content: string | null;
  };
}) {
  const command = useCommand(),
    id = useRef<string | null>(policy?.id ?? null),
    pending = useRef<{ fingerprint: string; operationId: string } | null>(null),
    [preview, setPreview] = useState(false),
    [content, setContent] = useState(policy?.draft ?? "");
  return (
    <form
      method="post"
      className="admin-form admin-card"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget),
          button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        void command.run(async () => {
          id.current ??= crypto.randomUUID();
          const fingerprint = JSON.stringify([
            id.current,
            text(form, "slug"),
            text(form, "title"),
            content,
            button?.value,
          ]);
          if (pending.current && pending.current.fingerprint !== fingerprint) {
            throw new Error(
              "Hay una publicación sin confirmar. Reintenta primero con el mismo contenido o recarga para revisar su historial",
            );
          }
          pending.current ??= { fingerprint, operationId: crypto.randomUUID() };
          const value = policyDraftSchema.parse({
            id: id.current,
            slug: text(form, "slug"),
            title: text(form, "title"),
            content,
            publish: button?.value === "publish",
            operationId: pending.current.operationId,
          });
          const result = await adminPost("policy", value);
          pending.current = null;
          return result;
        });
      }}
    >
      <h2>{policy?.title ?? "Nuevo documento comercial"}</h2>
      {policy && (
        <p>
          Versión publicada: {policy.version || "ninguna"}. Cada publicación crea una versión
          inmutable.
        </p>
      )}
      <fieldset disabled={command.busy} className="admin-form-lock">
        <label>
          Documento
          <select name="slug" defaultValue={policy?.slug ?? "privacidad"}>
            {[
              ["privacidad", "Privacidad"],
              ["condiciones", "Condiciones de compra"],
              ["entregas", "Entregas y recojo"],
              ["cancelaciones", "Cancelaciones"],
              ["devoluciones", "Cambios y devoluciones"],
            ]
              .filter(([slug]) => !policy || slug === policy.slug)
              .map(([slug, label]) => (
                <option key={slug} value={slug}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        <label>
          Título
          <input name="title" defaultValue={policy?.title} required maxLength={160} />
        </label>
        <label>
          Contenido en texto plano
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={14}
            maxLength={30000}
            required
          />
        </label>
      </fieldset>
      <button
        type="button"
        className="admin-button admin-button-muted"
        onClick={() => setPreview(!preview)}
      >
        Vista previa
      </button>
      {preview && <article className="shop-policy-content admin-notice">{content}</article>}
      <div className="admin-actions">
        <button name="action" value="draft" className="admin-button" disabled={command.busy}>
          Guardar borrador
        </button>
        <button name="action" value="publish" className="admin-button" disabled={command.busy}>
          Publicar expresamente
        </button>
      </div>
      <p role="status">{command.message}</p>
    </form>
  );
}
