import { connection } from "next/server";
import { notFound } from "next/navigation";
import { administrationEnabled } from "../../../lib/administration-runtime";
import { LoginForm } from "../../../components/admin/auth-form";
import Link from "next/link";
export default async function LoginPage() {
  await connection();
  if (!administrationEnabled()) {
    notFound();
  }
  return (
    <section className="admin-login">
      <span className="admin-eyebrow">ZUMA · ESPACIO PRIVADO</span>
      <h1>
        Tu tienda,
        <br />
        <em>en tus manos.</em>
      </h1>
      <p>Accede a tu tienda con la cuenta administrativa autorizada.</p>
      <LoginForm />
      <Link href="/admin/recuperar">¿Necesitas recuperar el acceso?</Link>
      <aside className="admin-notice">
        Acceso privado. Las solicitudes y pagos se gestionan exclusivamente desde una sesión
        autorizada.
      </aside>
    </section>
  );
}
