import Link from "next/link";
export default function NotFound() {
  return (
    <main id="contenido" className="container empty-page">
      <p className="eyebrow">UN PEQUEÑO DESVÍO</p>
      <h1>
        Esta página <em>no está aquí.</em>
      </h1>
      <p>Podemos volver a la colección y encontrar otra inspiración.</p>
      <Link href="/catalogo" className="button button-wine">
        Explorar la colección
      </Link>
    </main>
  );
}
