import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { OrderControls } from "../../../../components/admin/commerce-forms";
import {
  OrderRevisionEditor,
  AdministrativePrivacyRecording,
  NotificationRetry,
} from "../../../../components/admin/commercial-controls";
import { adminCommerceContext } from "../../../../lib/admin-commerce";
import { CommerceError } from "../../../../repositories/commerce";
import { formatBolivianos } from "../../../../services/pricing/money";
import { orderStatusLabels, orderEventLabels } from "../../../../config/commerce-labels";
import { isDemoOrder, DEMO_LABEL } from "../../../../config/demo-checkout";
import { commercialStage } from "../../../../services/commerce/bolivia";
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { commerce, runtime } = await adminCommerceContext();
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) {
    notFound();
  }
  const order = await commerce.order(parsed.data).catch((error) => {
    if (error instanceof CommerceError && error.reason === "missing") {
      notFound();
    }
    throw error;
  });
  const methods = await commerce.methods(false);
  const notification = await commerce.notificationStatus(order.id);
  const revisions = await commerce.revisionHistory(order.id);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <Link href="/admin/pedidos">← Solicitudes</Link>
        <h1>{order.number}</h1>
        <div className="admin-grid">
          <section className="admin-card">
            <h2>Cliente y entrega</h2>
            <p>{order.name}</p>
            <p>
              {order.phone} · {order.email}
            </p>
            <p>
              {order.address} · {order.city}
            </p>
            <p>{order.notes}</p>
            <p>
              {order.delivery.name} · {order.delivery.instructions}
            </p>
          </section>
          <section className="admin-card">
            <h2>Resumen registrado</h2>
            {order.lines.map((line) => (
              <p key={line.variantId}>
                {line.productName} · {line.label} × {line.quantity}
                <strong> Bs {formatBolivianos(BigInt(line.totalCents))}</strong>
              </p>
            ))}
            <p>
              Entrega:{" "}
              {order.delivery.quoteRequired !== false && !isDemoOrder(order.number)
                ? "Costo y plazo pendientes de cotización"
                : `Bs ${formatBolivianos(BigInt(order.deliveryCents))}`}
            </p>
            {order.delivery.leadTime && <p>Plazo cotizado: {order.delivery.leadTime}</p>}
            <h3>Total: Bs {formatBolivianos(BigInt(order.totalCents))}</h3>
            <p>Estado: {orderStatusLabels[order.status]}</p>
            <p>Seguimiento comercial: {commercialStage(order)}</p>
          </section>
        </div>
        <p className="admin-notice">
          {isDemoOrder(order.number)
            ? DEMO_LABEL + ". No se generaron notificaciones externas. "
            : "Correo al administrador: "}
          {notification?.state === "sent"
            ? "aceptado por el proveedor; entrega final no confirmada"
            : notification?.lastError === "provider_missing"
              ? "no enviado; falta configurar e integrar un proveedor de correo"
              : "no se ha confirmado su entrega"}
          . La solicitud permanece registrada en el panel.
        </p>
        <OrderControls order={order} methods={methods.payment} />
        {runtime.communicationsEnabled && !isDemoOrder(order.number) && (
          <NotificationRetry orderId={order.id} enabled={!!runtime.notifications} />
        )}
        {runtime.controlsEnabled && !isDemoOrder(order.number) && (
          <OrderRevisionEditor order={order} />
        )}
        {runtime.controlsEnabled && !isDemoOrder(order.number) && (
          <AdministrativePrivacyRecording orderId={order.id} />
        )}
        {!!revisions.length && (
          <section className="admin-card">
            <h2>Revisiones de la solicitud</h2>
            <p>Últimas 20 revisiones; el registro inicial se conserva sin cambios.</p>
            {revisions.map((r) => (
              <details key={r.id}>
                <summary>
                  {new Date(r.createdAt).toLocaleString("es-BO")} · Bs{" "}
                  {formatBolivianos(BigInt(r.total))} ·{" "}
                  {r.acceptedAt ? "Aceptada" : "Pendiente de aceptación"}
                </summary>
                <p>{r.reason}</p>
                <p>{r.agreement}</p>
              </details>
            ))}
          </section>
        )}
        <section className="admin-card">
          <h2>Historial</h2>
          {order.events.map((event, index) => (
            <p key={index}>
              <time>{new Date(event.createdAt).toLocaleString("es-BO")}</time> ·{" "}
              {orderEventLabels[event.kind] ?? "Acción administrativa"} · {event.note}
            </p>
          ))}
          <h2>Pagos recibidos</h2>
          {order.payments.map((payment) => (
            <p key={payment.id}>
              {new Date(payment.createdAt).toLocaleString("es-BO")} · Bs{" "}
              {formatBolivianos(BigInt(payment.amountCents))} · {payment.reference}
            </p>
          ))}
        </section>
      </div>
    </>
  );
}
