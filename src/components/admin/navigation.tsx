import Link from "next/link";
import { LogoutButton } from "./auth-form";
export function AdminNavigation() {
  return (
    <header className="admin-nav">
      <Link href="/admin" className="admin-logo">
        zuma{" "}
        <small>
          ADMIN · {process.env.ZUMA_ENVIRONMENT === "production" ? "PRODUCCIÓN" : "DESARROLLO"}
        </small>
      </Link>
      <nav aria-label="Administración">
        <Link href="/admin">Productos</Link>
        <Link href="/admin/importados">Revisar importados</Link>
        <Link href="/admin/clasificaciones">Marcas y categorías</Link>
        <Link href="/admin/inventario">Inventario</Link>
        <Link href="/admin/pedidos">Solicitudes</Link>
        <Link href="/admin/promociones">Promociones</Link>
        <Link href="/admin/clientes">Contactos</Link>
        <Link href="/admin/configuracion">Configuración</Link>
        <Link href="/admin/politicas">Políticas</Link>
        <Link href="/admin/privacidad">Privacidad</Link>
        <Link href="/admin/seguridad">Seguridad</Link>
        <Link
          href={process.env.ZUMA_SHOP_ENABLED === "true" ? "/catalogo" : "/desarrollo/catalogo"}
          target="_blank"
        >
          Ver catálogo ↗
        </Link>
        <LogoutButton />
      </nav>
    </header>
  );
}
