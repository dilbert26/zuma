"use client";
export default function DevelopmentCatalogError({ reset }: { reset: () => void }) {
  return (
    <div className="admin-content">
      <h1>Catálogo no disponible</h1>
      <p>
        No se pudo consultar el entorno de desarrollo. No se sustituyen los datos con productos
        ficticios.
      </p>
      <button className="admin-button" onClick={reset}>
        Volver a cargar
      </button>
    </div>
  );
}
