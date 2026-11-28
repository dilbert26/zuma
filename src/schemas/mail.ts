import { z } from "zod";
export const mailConfigurationSchema = z.strictObject({
  provider: z.literal("resend"),
  apiKey: z
    .string()
    .min(16)
    .max(512)
    .regex(/^re_[\x21-\x7e]+$/),
  from: z.email().max(254),
});
export const mailMessageSchema = z.strictObject({
  from: z.email().max(254),
  to: z.array(z.email().max(254)).length(1),
  subject: z
    .string()
    .min(1)
    .max(200)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v)),
  text: z.string().min(1).max(30000),
});
export type MailMessage = z.infer<typeof mailMessageSchema>;
export type MailConfiguration = z.infer<typeof mailConfigurationSchema>;
export interface MailTransport {
  send(message: MailMessage, idempotencyKey: string): Promise<string>;
}
