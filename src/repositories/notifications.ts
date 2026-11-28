import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { mailMessageSchema, type MailMessage } from "../schemas/mail.ts";
import { formatBolivianos } from "../services/pricing/money.ts";

type Claim =
  | { state: "claimed"; id: string; lease: string; message: MailMessage }
  | { state: "accepted" | "busy" | "expired" };
export class NotificationRepository {
  private readonly pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  async claim(orderId: string, from: string, origin: string): Promise<Claim> {
    z.uuid().parse(orderId);
    z.email().parse(from);
    if (new URL(origin).origin !== origin) {
      throw new RepositoryError("constraint_violation");
    }
    return withTransaction(this.pool, async (c) => {
      const job = (
        await c.query(
          "SELECT id,state,attempts,message,first_attempt_at,lease_until>clock_timestamp() AS busy,first_attempt_at<clock_timestamp()-interval '23 hours 30 minutes' AS expired FROM zuma.notification_outbox WHERE order_id=$1 FOR UPDATE",
          [orderId],
        )
      ).rows[0];
      if (!job) {
        throw new RepositoryError("not_found");
      }
      if (job.state === "sent") {
        return { state: "accepted" };
      }
      if (job.busy) {
        return { state: "busy" };
      }
      if (job.expired || job.attempts >= 20) {
        await c.query(
          "UPDATE zuma.notification_outbox SET state='failed',last_error='delivery_failed',retry_expired=true,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
          [job.id],
        );
        return { state: "expired" };
      }
      let message: MailMessage;
      if (job.message) {
        message = mailMessageSchema.parse(job.message);
      } else {
        const order = (
          await c.query(
            "SELECT number,customer_name AS name,created_at AS created,total_cents::text AS total FROM zuma.shop_orders WHERE id=$1",
            [orderId],
          )
        ).rows[0];
        const recipient = (
          await c.query(
            "SELECT u.email FROM zuma.admin_identity i JOIN zuma.admin_auth_user u ON u.id=i.user_id WHERE i.enabled AND i.singleton",
          )
        ).rows[0];
        if (!order || !recipient) {
          throw new RepositoryError("not_found");
        }
        const lines = (
          await c.query(
            "SELECT product_name AS name,variant_label AS label,quantity,total_cents::text AS total FROM zuma.shop_order_lines WHERE order_id=$1 ORDER BY id",
            [orderId],
          )
        ).rows;
        message = mailMessageSchema.parse({
          from,
          to: [recipient.email],
          subject: "Zuma · Nueva solicitud " + order.number,
          text: [
            "Nueva solicitud de compra: " + order.number,
            "Fecha: " + new Date(order.created).toISOString(),
            "Nombre informado: " + order.name,
            ...lines.map(
              (l) =>
                `${l.name} · ${l.label} × ${l.quantity} · Bs ${formatBolivianos(BigInt(l.total))}`,
            ),
            "Total solicitado: Bs " + formatBolivianos(BigInt(order.total)),
            "Ver detalle protegido: " + new URL("/admin/pedidos/" + orderId, origin).href,
            "Solicitud inicial pendiente de revisión; no confirma venta, pago ni disponibilidad.",
          ].join("\n"),
        });
      }
      const lease = randomUUID();
      await c.query(
        "UPDATE zuma.notification_outbox SET state='pending',attempts=attempts+1,message=$2::jsonb,first_attempt_at=COALESCE(first_attempt_at,clock_timestamp()),lease_id=$3,lease_until=clock_timestamp()+interval '90 seconds',last_error=NULL,updated_at=now() WHERE id=$1",
        [job.id, JSON.stringify(message), lease],
      );
      return { state: "claimed", id: job.id, lease, message };
    });
  }
  async finish(id: string, lease: string, providerId: string | null) {
    return withClient(this.pool, async (c) => {
      const changed = await c.query(
        "UPDATE zuma.notification_outbox SET state=$3,provider_id=$4,last_error=$5,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2",
        [
          z.uuid().parse(id),
          z.uuid().parse(lease),
          providerId ? "sent" : "failed",
          providerId ? z.uuid().parse(providerId) : null,
          providerId ? null : "delivery_failed",
        ],
      );
      if (changed.rowCount !== 1) {
        throw new RepositoryError("conflict");
      }
    });
  }
}
