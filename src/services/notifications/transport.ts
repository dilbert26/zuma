import "server-only";
import { z } from "zod";
import {
  mailConfigurationSchema,
  mailMessageSchema,
  type MailConfiguration,
  type MailMessage,
  type MailTransport,
} from "../../schemas/mail.ts";
export class MailError extends Error {
  readonly reason: "unavailable" | "delivery_failed" | "retry_window_expired";
  constructor(reason: MailError["reason"]) {
    super("No se confirmó el aviso por correo");
    this.reason = reason;
  }
}
/** Endpoint fijo, sin redirecciones ni errores originales. No conserva cuerpos del proveedor. */
export class ResendTransport implements MailTransport {
  private readonly configuration: MailConfiguration;
  private readonly request: typeof fetch;
  constructor(configuration: unknown, request: typeof fetch = fetch) {
    try {
      this.configuration = mailConfigurationSchema.parse(configuration);
    } catch {
      throw new MailError("unavailable");
    }
    this.request = request;
  }
  async send(value: MailMessage, idempotencyKey: string): Promise<string> {
    try {
      if (
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined &&
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "1"
      ) {
        throw new Error();
      }
      const message = mailMessageSchema.parse(value);
      if (
        message.from !== this.configuration.from ||
        !/^[a-zA-Z0-9/_-]{1,256}$/.test(idempotencyKey)
      ) {
        throw new Error();
      }
      const response = await this.request("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.configuration.apiKey}`,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(message),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error();
      }
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) {
            break;
          }
          length += part.value.byteLength;
          if (length > 4096) {
            throw new Error();
          }
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return z
        .uuid()
        .parse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))).id,
        );
    } catch {
      throw new MailError("delivery_failed");
    }
  }
}
