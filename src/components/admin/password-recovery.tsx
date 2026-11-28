"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  recoveryToken,
  recoveryRequestSchema,
  recoveryResetSchema,
} from "../../schemas/password-recovery";
const subscribe = () => () => {};
const recoveryEndpoints = {
  request: "/api/auth/request-password-reset",
  reset: "/api/auth/reset-password",
};
export function PasswordRecovery() {
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return mounted ? <RecoveryForm /> : <p role="status">Preparando recuperación privada…</p>;
}
function RecoveryForm() {
  const [token] = useState(() => recoveryToken(window.location.hash)),
    [done, setDone] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [linkState, setLinkState] = useState<"preparing" | "ready" | "failed">("preparing"),
    lock = useRef(false);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) {
        return;
      }
      try {
        window.history.replaceState(null, "", window.location.pathname);
        setLinkState("ready");
      } catch {
        setLinkState("failed");
      }
    });
    return () => {
      active = false;
    };
  }, []);
  if (linkState !== "ready") {
    return (
      <p role="status">
        {linkState === "failed"
          ? "El navegador no permitió proteger el enlace. Cierra esta página y utiliza un navegador confiable antes de continuar"
          : "Preparando enlace privado…"}
      </p>
    );
  }
  if (done) {
    return (
      <>
        <p role="status">{message}</p>
        <Link href="/admin/login">Volver al inicio de sesión</Link>
      </>
    );
  }
  return (
    <form
      method="post"
      className="admin-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (lock.current) {
          return;
        }
        const form = e.currentTarget,
          data = new FormData(form);
        const input = token
          ? recoveryResetSchema.safeParse({ token, newPassword: data.get("password") })
          : recoveryRequestSchema.safeParse({ email: data.get("email") });
        if (!input.success) {
          setMessage(
            token
              ? "La contraseña debe cumplir los requisitos de 15 a 128 caracteres"
              : "Revisa el correo",
          );
          return;
        }
        if (token && data.get("password") !== data.get("confirmation")) {
          setMessage("Las contraseñas no coinciden");
          return;
        }
        lock.current = true;
        setBusy(true);
        setMessage("");
        try {
          const endpoint = recoveryEndpoints[token ? "reset" : "request"];
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(input.data),
            cache: "no-store",
            credentials: "same-origin",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(20000),
          });
          const value = await response.json();
          if (!response.ok) {
            setMessage(
              typeof value.error === "string" ? value.error : "No se confirmó la recuperación",
            );
            return;
          }
          form.reset();
          setDone(true);
          setMessage(
            token
              ? "Contraseña actualizada y sesiones anteriores revocadas. Inicia sesión nuevamente"
              : "Si el correo corresponde a la cuenta autorizada, recibirás un enlace privado de un solo uso. Revisa también la carpeta de correo no deseado",
          );
        } catch {
          setMessage(
            "El resultado no se pudo confirmar. No compartas el enlace ni la contraseña. Comprueba el acceso antes de solicitar otra recuperación",
          );
        } finally {
          lock.current = false;
          setBusy(false);
        }
      }}
    >
      <fieldset className="admin-form-lock" disabled={busy}>
        {token ? (
          <>
            <label>
              Nueva contraseña (15 a 128 caracteres)
              <input
                name="password"
                type="password"
                minLength={15}
                maxLength={128}
                autoComplete="new-password"
                required
              />
            </label>
            <label>
              Confirma la contraseña
              <input
                name="confirmation"
                type="password"
                minLength={15}
                maxLength={128}
                autoComplete="new-password"
                required
              />
            </label>
          </>
        ) : (
          <label>
            Correo de administración
            <input name="email" type="email" maxLength={254} autoComplete="username" required />
          </label>
        )}
        <button className="admin-button">
          {busy ? "Comprobando…" : token ? "Guardar nueva contraseña" : "Solicitar enlace privado"}
        </button>
      </fieldset>
      <p role="status">{message}</p>
      <Link href="/admin/login">Volver al acceso</Link>
    </form>
  );
}
