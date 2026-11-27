import { AdminNavigation } from "../../../components/admin/navigation";
import {
  BusinessConfiguration,
  DeliveryForm,
  PaymentMethodForm,
} from "../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../lib/admin-commerce";
export default async function ConfigurationPage() {
  const { commerce } = await adminCommerceContext();
  const [configuration, methods] = await Promise.all([
    commerce.configuration(),
    commerce.methods(false),
  ]);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Configuración comercial</h1>
        <aside className="admin-notice">
          Las notificaciones y recuperación por correo están pendientes de un proveedor autorizado.
          No se envían mensajes automáticamente.{" "}
          {!configuration.whatsapp &&
            "Completa también el WhatsApp comercial antes de lanzar la tienda."}
        </aside>
        <p>
          Completa únicamente datos aprobados del negocio. Los métodos desactivados no aparecen en
          nuevas solicitudes.
        </p>
        <BusinessConfiguration initial={configuration} />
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
