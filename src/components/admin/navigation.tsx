import Link from "next/link";
import { LogoutButton } from "./auth-form";
export function AdminNavigation() {
  return (
    <header className="admin-nav">
      <Link href="/admin" className="admin-logo">
        zuma <small>ADMIN · DESARROLLO</small>
      </Link>
      <nav aria-label="Administración">
        <Link href="/admin">Productos</Link>
        <Link href="/admin/clasificaciones">Marcas y categorías</Link>
        <Link href="/desarrollo/catalogo" target="_blank">
          Ver catálogo ↗
        </Link>
        <LogoutButton />
      </nav>
    </header>
  );
}
