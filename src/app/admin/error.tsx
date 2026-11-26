"use client";
export default function AdminError({ reset }: { reset: () => void }) {
  return (
    <section className="admin-login">
      <h1>Administración no disponible</h1>
      <p role="alert">
        No se completó la operación. Revisa la conexión de desarrollo y la configuración local. No
        se muestran errores internos.
      </p>
      <button className="admin-button" onClick={reset}>
        Volver a cargar
      </button>
      <a href="/admin/login">Ir al acceso</a>
    </section>
  );
}
