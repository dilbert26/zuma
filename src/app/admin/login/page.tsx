import { connection } from "next/server";
import { notFound } from "next/navigation";
import { developmentAdminEnabled } from "../../../lib/development-admin";
import { LoginForm } from "../../../components/admin/auth-form";
export default async function LoginPage() {
  await connection();
  if (!developmentAdminEnabled()) {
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
      <p>Accede al catálogo de desarrollo con tu cuenta administrativa.</p>
      <LoginForm />
      <aside className="admin-notice">
        Entorno independiente zuma-development. No administra la demostración publicada en Vercel ni
        acepta pedidos.
      </aside>
    </section>
  );
}
