"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { administratorLoginSchema } from "../../schemas/auth";

export function LoginForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="admin-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) {
          return;
        }
        const form = event.currentTarget;
        const data = new FormData(form);
        const input = administratorLoginSchema.safeParse({
          email: data.get("email"),
          password: data.get("password"),
        });
        if (!input.success) {
          setMessage("Revisa el correo y la contraseña (15 a 128 caracteres)");
          return;
        }
        setPending(true);
        setMessage("");
        try {
          const response = await fetch("/api/auth/sign-in/email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input.data),
            cache: "no-store",
          });
          const result = await response.json();
          form.reset();
          if (!response.ok || result.success !== true) {
            setMessage(result.error ?? "No se pudo iniciar sesión");
            return;
          }
          router.replace("/admin");
          router.refresh();
        } catch {
          form.reset();
          setMessage("No se pudo conectar. Revisa la configuración de desarrollo");
        } finally {
          setPending(false);
        }
      }}
    >
      <label>
        Correo administrativo
        <input name="email" type="email" autoComplete="username" required maxLength={254} />
      </label>
      <label>
        Contraseña
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          minLength={15}
          maxLength={128}
        />
      </label>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <button disabled={pending} className="admin-button">
        {pending ? "Verificando…" : "Entrar a Zuma Admin"}
      </button>
      <p className="admin-muted">
        Sin registro público. Sesión de hasta ocho horas. No guardamos tu contraseña en el
        navegador.
      </p>
    </form>
  );
}

export function LogoutButton({ all = false }: { all?: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <div>
      <button
        type="button"
        className="admin-link-button"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError("");
          try {
            const response = await fetch(all ? "/api/auth/revoke-all" : "/api/auth/sign-out", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
              cache: "no-store",
            });
            const result = await response.json();
            if (!response.ok || result.revoked !== true) {
              throw new Error();
            }
            window.location.replace("/admin/login");
          } catch {
            setError(
              "No se confirmó el cierre de sesión. Reintenta; para cerrar todas, inicia sesión de nuevo si pasaron cinco minutos",
            );
            setPending(false);
          }
        }}
      >
        {pending ? "Cerrando…" : all ? "Cerrar todas las sesiones" : "Cerrar sesión"}
      </button>
      <span role="alert">{error}</span>
    </div>
  );
}
