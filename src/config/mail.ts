import "server-only";
import { parseEnv } from "node:util";
import { mailConfigurationSchema, type MailConfiguration } from "../schemas/mail.ts";
import { MailError } from "../services/notifications/transport.ts";
import { readDevelopmentFile } from "../lib/development-files.ts";
/** Ausente implica desactivado; una configuración parcial o inválida bloquea el envío. */
export async function loadMailConfiguration(
  root = process.cwd(),
  environment = process.env,
): Promise<MailConfiguration | null> {
  if (environment.ZUMA_MAIL_ENABLED !== "true") {
    return null;
  }
  try {
    let input: Readonly<Record<string, string | undefined>> = environment;
    if (
      environment.ZUMA_ENVIRONMENT === "development" &&
      environment.NODE_ENV === "development" &&
      !environment.VERCEL
    ) {
      input = parseEnv(await readDevelopmentFile(root, ".env.zuma-mail.local", 16384));
      const keys = ["ZUMA_MAIL_PROVIDER", "ZUMA_MAIL_API_KEY", "ZUMA_MAIL_FROM"];
      if (
        Object.keys(input).length !== keys.length ||
        Object.keys(input).some((k) => !keys.includes(k))
      ) {
        throw new Error();
      }
    } else if (
      environment.ZUMA_ENVIRONMENT !== "production" ||
      environment.NODE_ENV !== "production"
    ) {
      throw new Error();
    }
    return mailConfigurationSchema.parse({
      provider: input.ZUMA_MAIL_PROVIDER,
      apiKey: input.ZUMA_MAIL_API_KEY,
      from: input.ZUMA_MAIL_FROM,
    });
  } catch {
    throw new MailError("unavailable");
  }
}
