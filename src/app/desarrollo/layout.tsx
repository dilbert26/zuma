import { Suspense } from "react";
import type { Metadata } from "next";
import "../admin/admin.css";
export const metadata: Metadata = {
  title: "Catálogo de desarrollo",
  robots: { index: false, follow: false },
};
export default function DevelopmentLayout({ children }: { children: React.ReactNode }) {
  return (
    <main data-admin id="contenido" className="admin-shell">
      <Suspense fallback={<p className="admin-notice">Cargando catálogo de desarrollo…</p>}>
        {children}
      </Suspense>
    </main>
  );
}
