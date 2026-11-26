import type { Metadata } from "next";
import { Suspense } from "react";
import "./admin.css";
export const metadata: Metadata = {
  title: "Administración de desarrollo",
  robots: { index: false, follow: false },
};
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="contenido" data-admin className="admin-shell">
      <Suspense fallback={<p className="admin-notice">Verificando acceso…</p>}>{children}</Suspense>
    </main>
  );
}
