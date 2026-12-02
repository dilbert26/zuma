"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { sellerProfileSchema, type SellerProfile } from "../../schemas/bolivia";
import { sellerRequirements } from "../../services/commerce/bolivia";
import { adminPost } from "../../lib/admin-command";

const fields = [
  ["legalName", "Nombre o razón social real del vendedor"],
  ["address", "Domicilio real de atención y reclamaciones"],
  ["taxIdentifier", "NIT, cuando corresponda al régimen confirmado"],
  ["billingInstructions", "Cómo se emitirá y entregará la factura o documento fiscal aplicable"],
  ["serviceHours", "Horario de atención"],
  ["complaintsEmail", "Correo real de reclamaciones"],
  ["consumerReview", "Referencia y fecha de revisión de derechos del consumidor y reclamaciones"],
  [
    "taxReview",
    "Referencia de confirmación del régimen, NIT y modalidad de facturación por el responsable tributario",
  ],
  ["cosmeticsReview", "Referencia de verificación de proveedores, NSO y etiquetado aplicables"],
] as const;
export function BoliviaConfiguration({
  profile,
  available,
}: {
  profile: SellerProfile;
  available: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    lock = useRef(false),
    router = useRouter();
  return (
    <section className="admin-card">
      <h2>Vendedor y lanzamiento en Bolivia</h2>
      <p>
        País: Bolivia · moneda: BOB (Bs). Solo QR y transferencia con verificación manual. El envío
        se cotiza y acepta antes de solicitar el pago.
      </p>
      {!available && (
        <p className="admin-notice">
          Pendiente de autorizar y aplicar 0011_bolivia_launch.sql. Esta ficha no se guarda ni
          habilita ventas hasta entonces.
        </p>
      )}
      <p>
        Completa también WhatsApp y correo en Datos comerciales, y publica los cinco documentos
        revisados en Políticas. La constancia del pedido no sustituye una factura.
      </p>
      <ul>
        {sellerRequirements(profile).map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <form
        method="post"
        className="admin-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (lock.current) {
            return;
          }
          lock.current = true;
          setBusy(true);
          try {
            const f = new FormData(e.currentTarget);
            const value = sellerProfileSchema.parse({
              ...Object.fromEntries(fields.map(([key]) => [key, String(f.get(key) ?? "")])),
              country: "BO",
              currency: "BOB",
              policiesApproved: f.has("policiesApproved"),
            });
            await adminPost("seller", value);
            setMessage(
              "Ficha guardada. Las ventas permanecen deshabilitadas hasta una activación expresa y la verificación completa.",
            );
            router.refresh();
          } catch {
            setMessage(
              "No se confirmó el guardado. Revisa los campos, el esquema y tus permisos; no se habilitaron ventas.",
            );
          } finally {
            lock.current = false;
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={!available || busy} className="admin-fields admin-form-lock">
          {fields.map(([key, label]) => (
            <label key={key}>
              {label}
              <textarea
                name={key}
                defaultValue={profile[key]}
                maxLength={
                  key === "taxIdentifier"
                    ? 40
                    : key === "legalName"
                      ? 200
                      : key === "complaintsEmail"
                        ? 254
                        : key === "address"
                          ? 500
                          : key === "serviceHours"
                            ? 300
                            : 1000
                }
              />
            </label>
          ))}
          <label className="admin-wide">
            <input
              name="policiesApproved"
              type="checkbox"
              defaultChecked={profile.policiesApproved}
            />{" "}
            Confirmo la revisión y aprobación de privacidad, compra, entregas, cancelaciones,
            cambios/devoluciones y del canal de reclamaciones.
          </label>
          <button className="admin-button">Guardar ficha del vendedor</button>
        </fieldset>
        <p role="status">{message}</p>
      </form>
    </section>
  );
}
