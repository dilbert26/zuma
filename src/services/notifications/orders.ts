import "server-only";
import type { MailTransport } from "../../schemas/mail.ts";
import type { NotificationRepository } from "../../repositories/notifications.ts";
export class OrderNotifications {
  private readonly repository: NotificationRepository;
  private readonly transport: MailTransport;
  private readonly from: string;
  private readonly origin: string;
  constructor(
    repository: NotificationRepository,
    transport: MailTransport,
    from: string,
    origin: string,
  ) {
    this.repository = repository;
    this.transport = transport;
    this.from = from;
    this.origin = origin;
  }
  /** Nunca altera ni revierte el pedido. Las llamadas externas ocurren tras liberar la transacción. */
  async notify(orderId: string): Promise<"accepted" | "busy" | "expired" | "failed" | "uncertain"> {
    try {
      const claim = await this.repository.claim(orderId, this.from, this.origin);
      if (claim.state !== "claimed") {
        return claim.state;
      }
      let providerId: string;
      try {
        providerId = await this.transport.send(claim.message, "zuma-order/" + claim.id);
      } catch {
        await this.repository.finish(claim.id, claim.lease, null);
        return "failed";
      }
      try {
        await this.repository.finish(claim.id, claim.lease, providerId);
        return "accepted";
      } catch {
        return "uncertain";
      }
    } catch {
      return "uncertain";
    }
  }
}
