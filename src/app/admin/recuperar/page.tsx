import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import {
  administrationEnabled,
  getAdministrationRuntime,
} from "../../../lib/administration-runtime";
import { PasswordRecovery } from "../../../components/admin/password-recovery";
export const metadata = {
  title: "Recuperación privada",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};
export default async function RecoveryPage() {
  await connection();
  if (!administrationEnabled()) {
    notFound();
  }
  let enabled = false;
  try {
    enabled = (await getAdministrationRuntime()).recoveryEnabled;
  } catch {}
  return (
    <section className="admin-login">
      <span className="admin-eyebrow">ZUMA · ACCESO PRIVADO</span>
      <h1>
        Recupera tu <em>acceso.</em>
      </h1>
      {enabled ? (
        <>
          <p>
            Enlace temporal de un solo uso. Nunca compartas tu contraseña o enlace de recuperación.
          </p>
          <PasswordRecovery />
        </>
      ) : (
        <>
          <p className="admin-notice">
            La recuperación por correo no está disponible. El responsable debe verificar el servicio
            de correo y la configuración antes de activarla. No se creó ninguna cuenta ni sesión.
          </p>
          <Link href="/admin/login">Volver al acceso</Link>
        </>
      )}
    </section>
  );
}
