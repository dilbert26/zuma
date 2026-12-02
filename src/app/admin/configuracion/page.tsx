import { AdminNavigation } from "../../../components/admin/navigation";
import {
  BusinessConfiguration,
  DeliveryForm,
  PaymentMethodForm,
} from "../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../lib/admin-commerce";
import { mailStatusMessage } from "../../../config/commerce-labels";
import { demoCheckoutEnabled, DEMO_LABEL } from "../../../config/demo-checkout";
import { BoliviaConfiguration } from "../../../components/admin/bolivia-configuration";
export default async function ConfigurationPage() {
  const { commerce, runtime } = await adminCommerceContext();
  if (demoCheckoutEnabled()) {
    return (
      <>
        <AdminNavigation />
        <div className="admin-content">
          <h1>Configuración de demostración</h1>
          <p className="admin-notice">
            {DEMO_LABEL}. Pago y entrega simulados, sin QR, mensajes ni correos. La configuración
            comercial permanece intacta y su modificación está bloqueada mientras se ejecuta con
            --demo.
          </p>
          <p>
            Los formularios existentes permiten configurar WhatsApp, pagos manuales y entregas en
            una instancia administrativa sin --demo. Las políticas se gestionan en Políticas. El
            proveedor y remitente de correo requieren configuración privada del servidor; indicar un
            correo de contacto no activa las notificaciones. Preparar estos datos no autoriza
            habilitar pedidos reales ni cambiar el modo de esta instancia.
          </p>
        </div>
      </>
    );
  }
  const [configuration, methods, seller] = await Promise.all([
    commerce.configuration(),
    commerce.methods(false),
    commerce.sellerProfile(),
  ]);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Configuración comercial</h1>
        <aside className="admin-notice">
          {mailStatusMessage({
            mailUnavailable: runtime.mailUnavailable,
            notificationsEnabled: runtime.notifications !== null,
            recoveryEnabled: runtime.recoveryEnabled,
          })}{" "}
          {!configuration.whatsapp &&
            "Completa también el WhatsApp comercial antes de lanzar la tienda."}
        </aside>
        <p>
          Completa únicamente datos aprobados del negocio. Los métodos desactivados no aparecen en
          nuevas solicitudes.
        </p>
        <BusinessConfiguration initial={configuration} />
        <BoliviaConfiguration {...seller} />
        <h2>Entregas</h2>
        <div className="admin-grid">
          {methods.delivery.map((method) => (
            <DeliveryForm key={method.id + JSON.stringify(method)} method={method} />
          ))}
          <DeliveryForm />
        </div>
        <h2>Pagos manuales</h2>
        <div className="admin-grid">
          {methods.payment.map((method) => (
            <PaymentMethodForm key={method.id + JSON.stringify(method)} method={method} />
          ))}
          <PaymentMethodForm />
        </div>
      </div>
    </>
  );
}
