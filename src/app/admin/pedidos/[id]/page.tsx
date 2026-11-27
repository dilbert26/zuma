import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { OrderControls } from "../../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../../lib/admin-commerce";
import { CommerceError } from "../../../../repositories/commerce";
import { formatBolivianos } from "../../../../services/pricing/money";
import { orderStatusLabels, orderEventLabels } from "../../../../config/commerce-labels";
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { commerce } = await adminCommerceContext();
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
            <p>Entrega: Bs {formatBolivianos(BigInt(order.deliveryCents))}</p>
            <h3>Total: Bs {formatBolivianos(BigInt(order.totalCents))}</h3>
            <p>Estado: {orderStatusLabels[order.status]}</p>
          </section>
        </div>
        <p className="admin-notice">
          Correo al administrador:{" "}
          {notification?.state === "sent"
            ? "entrega registrada"
            : notification?.lastError === "provider_missing"
              ? "no enviado; falta configurar e integrar un proveedor de correo"
              : "no se ha confirmado su entrega"}
          . La solicitud permanece registrada en el panel.
        </p>
        <OrderControls order={order} methods={methods.payment} />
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
