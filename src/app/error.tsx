"use client";
import Link from "next/link";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main id="contenido" className="container shop-empty">
      <h1>No pudimos completar la consulta.</h1>
      <p>
        Tu carrito permanece en este navegador. Si estabas registrando una solicitud, comprueba su
        estado antes de enviarla otra vez.
      </p>
      <button className="button button-wine" onClick={reset}>
        Volver a intentar
      </button>
      <Link href="/pedido">Comprobar mi solicitud</Link>
      <Link href="/">Ir al inicio</Link>
    </main>
  );
}
