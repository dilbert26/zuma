/** Estado público y estático: no revela sesión, catálogo ni datos administrativos. */
export function RouteLoading() {
  return (
    <p className="admin-notice" role="status" aria-live="polite" data-route-loading>
      Cargando Zuma…
    </p>
  );
}
