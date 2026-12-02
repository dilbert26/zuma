# Lanzamiento controlado de Zuma en Bolivia

Decisión del propietario: ventas exclusivamente en Bolivia, moneda BOB (Bs),
marcas Ésika, Cyzone y L'Bel. QR y transferencia bancaria verificados manualmente;
sin tarjetas, crédito ni contraentrega. No se han habilitado ventas ni contratado servicios.

## Datos que debe completar el propietario

| Dato real aprobado                                                                   | Dónde registrarlo                                                                                 |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Primera selección, identidad, SKU, precio vigente, costo y existencias físicas       | `/admin/importados`: CSV, revisar, confirmar y aplicar, hasta 250 variantes por lote              |
| Nombre comercial, WhatsApp con 591 y ocho dígitos, correo de contacto                | `/admin/configuracion`, Datos comerciales                                                         |
| Identidad legal, domicilio, NIT según régimen, facturación, horarios y reclamaciones | `/admin/configuracion`, Vendedor y lanzamiento en Bolivia; necesita 0011 autorizada               |
| Banco, titular, cuenta, moneda, instrucciones y QR bancario auténtico                | `/admin/configuracion`, Pagos manuales; QR mediante URL HTTPS alojada y autorizada                |
| Cobertura, transportista y condiciones reales                                        | `/admin/configuracion`, Entregas; costo y plazo se cotizan por pedido                             |
| Privacidad, compra y reclamaciones, entregas, cancelaciones, cambios/devoluciones    | `/admin/politicas`: revisar borradores, vista previa y publicación expresa de las cinco versiones |
| Proveedor, remitente y destinatario de correo; recepción y recuperación verificadas  | Configuración privada del servidor, no el correo de contacto del formulario                       |

No enviar claves ni contraseñas por chat. Los 1.050 artículos provisionales no pasan
a definitivos automáticamente. Los precios de campaña no son precios de venta aprobados.
La fotografía auténtica conserva prioridad visual, pero no es obligatoria. Un artículo
sin imagen auténtica debe mostrar el marcador genérico, nunca una fotografía prestada.
Los identificadores históricos `ZUMA-TEST-` no se alteran ni exportan automáticamente.

En la instancia `--demo` la edición comercial sigue bloqueada. Su checkout acepta solo
datos sintéticos y no acredita pagos ni realiza reservas comerciales. No cambiar su modo
para sortear el bloqueo; preparar los datos en una instancia administrativa autorizada.

## Flujo de importe y pago

1. Recibir solicitud: revalidación de precios, stock, país BO y departamento. Sin reserva.
2. Mostrar **subtotal sin envío**. El cero interno del envío pendiente no significa gratuidad.
   No se muestran QR ni datos bancarios para pagar en este punto.
3. En el pedido administrativo, preparar una revisión con costo y plazo reales de envío.
   Se conserva la solicitud inicial y la cotización histórica.
4. El comprador acepta expresamente el importe final y el plazo desde su constancia;
   alternativamente, registrar el acuerdo ya comunicado con evidencia y motivo.
5. Confirmar administrativamente: revalidar productos, importes y disponibilidad;
   reservar stock y cupos en una transacción breve. Entonces pueden mostrarse instrucciones
   de pago. Una aceptación anterior no garantiza stock disponible al confirmar.
6. «Pago en revisión» registra seguimiento, no dinero. Solo «Confirmar pago manual»
   acredita el importe verificado; la referencia bancaria (banco y operación) no puede
   reutilizarse entre pedidos o métodos. La coincidencia exacta se serializa; verificar además banco y comprobante
   para detectar variantes de escritura o referencias proporcionadas incorrectamente.
7. Preparar después de verificar el pago; enviar después de completar el importe.
   Despachar descuenta físico y reserva una sola vez. Registrar entrega después del envío.
8. Cancelar libera las reservas correspondientes. Un pago previo no se reembolsa solo;
   requiere gestión y evidencia fuera del sistema, conservando el historial.

## Migración local pendiente

`0011_bolivia_launch.sql` propone exclusivamente `seller_profile` y
`order_fulfillment_events`, sin modificar migraciones anteriores ni datos comerciales.
`zuma_app`: SELECT de ambas; INSERT de columnas explícitas; UPDATE solo de ficha,
administrador responsable y fecha. Sin DELETE, DDL, mutación de eventos ni privilegios generales.
El marcador del núcleo continúa en contrato 7; esta es una extensión aditiva.

No fue aplicada. Antes de autorizarla: comparar SHA del archivo con la versión confirmada,
verificar destino/TLS/migraciones anteriores, estructura ausente y actividad compatible;
respaldar estado con ACL/cifrado; aplicar en una transacción y comprobar restricciones,
índices, FK, privilegios por columna y conservación de datos antes del COMMIT. Ante error,
ROLLBACK; ante COMMIT incierto, leer independientemente y no repetir automáticamente.
La recuperación preferida es desactivar ventas y volver al código anterior dejando las
dos tablas inactivas, sin borrarlas. Probar integración PostgreSQL en desarrollo después
de su aplicación autorizada; las pruebas simuladas no la sustituyen.

## Comprobación documental boliviana

No se inventaron textos legales, plazos de devolución, NIT ni registros. La aprobación
de formularios es una constancia del responsable; no valida documentos ante autoridades.

- **Consumidor:** revisar información veraz, identificación y contacto del proveedor,
  condiciones y total conocidos antes del pago, reclamaciones, publicidad, seguridad y
  privacidad. Adecuar los cinco documentos al negocio real y aprobarlos expresamente.
  Referencias oficiales: [Ley 453, AEMP](https://www.autoridadempresas.gob.bo/wp-content/uploads/2024/03/Ley-N%C2%B0-453-LGDUUCC.pdf),
  [reglamento de la Ley 453](https://gacetaoficialdebolivia.gob.bo/normas/verGratis_gob/152726).
- **Facturación:** el responsable tributario debe confirmar actividad, régimen, NIT y
  modalidad asignada, y cómo emitir/entregar el documento fiscal correspondiente.
  La constancia Zuma no es factura; no hay integración fiscal certificada.
  Contrastar el [compendio vigente del SIN](https://www.impuestos.gob.bo/index.php/compendio-tributario-actualizado/)
  y las [resoluciones de 2026](https://www.impuestos.gob.bo/index.php/rnd-2026/), incluyendo
  modificaciones posteriores al compendio. No se supone una exención ni un régimen concreto.
- **Cosméticos:** comprobar procedencia legítima, proveedores, NSO aplicable, etiquetado,
  lote y vencimiento, y obligaciones que correspondan al papel real del vendedor.
  La [Circular 23/2023 de AGEMED](https://www.agemed.gob.bo/circulares/2023/CIRCULAR-23-2023.pdf)
  recuerda la exigencia de NSO para comercialización de cosméticos; el
  [trámite oficial](https://www.gob.bo/tramites/80-cosmetico-nacional-servicio-por-registro-sanitario-inscripcion)
  referencia Decisión 833 y Resolución 2108. Esto no prueba el registro de ningún producto
  de Zuma ni convierte al vendedor en fabricante/importador. Confirmar documentación
  y normativa aplicable con el proveedor y responsable competente antes de lanzar.

## Publicación técnica y activación: dos actos separados

1. **Accesos y presupuesto:** conectar oficialmente la cuenta del proyecto Vercel `zumas`
   y confirmar Vercel Pro sin efectuar cargos automáticos. Autorizar un Supabase productivo
   independiente, su referencia exacta y presupuesto. No usar el proyecto original ni
   `emdbwbiybqbotwdtlula`. No se verificó el plan contratado de estas cuentas.
   [Vercel Pro](https://vercel.com/docs/plans/pro-plan).
2. **Base vacía:** preparar y revisar la instalación productiva para ese destino. Las
   migraciones de desarrollo contienen guardas y marcadores específicos: no ejecutarlas
   literalmente ni sustituir referencias mediante reemplazo masivo. El runtime productivo
   valida propósito `zuma-production`, referencia y huellas del núcleo 0001–0007.
   Preparar un ejecutor/manifest específico después de identificar el destino; aplicar
   solo estructura y permisos revisados, sin copiar tablas de clientes, sesiones, pedidos,
   CSV de prueba o configuración privada del desarrollo.
3. **Catálogo seleccionado:** exportar solo artículos comercialmente definitivos con
   identidad y fotografía/placeholder correctos. Preparar correspondencia explícita de
   SKU productivos y procedencia; no eliminar prefijos de prueba ni copiar todo el esquema.
   Esta exportación requiere la selección real del propietario y su revisión, aún pendientes.
4. **Configuración privada:** seguir `operacion-produccion.md`. Configurar variables
   `ZUMA_PRODUCTION_*` con valores nuevos, runtime `zuma_app`, CA y TLS verificado en ambos
   tramos; Better Auth con origen HTTPS exacto y secreto nuevo; Storage privado en servidor,
   bucket público de imágenes con escritura administrativa y MIME/límites verificados.
   Nunca usar `NEXT_PUBLIC` para secretos ni credenciales administrativas en runtime.
5. **Respaldos:** definir responsable y almacenamiento cifrado, copias diarias y retención
   de 30 días de PostgreSQL y fotografías por separado. Hacer una restauración comprobada
   en otro destino. Un backup de base no contiene objetos de Storage; no asumir retención
   suficiente por contratar un plan. [Documentación oficial](https://supabase.com/docs/guides/platform/backups).
6. **Preview:** usar el mismo proyecto Vercel y un despliegue Preview con configuración
   propia, checkout deshabilitado y sin notificaciones reales. Conservar el despliegue
   actual `zumas.vercel.app`. Validar HTTPS, cookies Secure, logout efectivo, permisos,
   imágenes y flujo sintético aislado sin contaminar datos comerciales.
7. **Publicación técnica:** promover únicamente la candidata aceptada con valores reales.
   `ZUMA_LIVE_SALES_ENABLED` ausente/false mantiene cerrado el checkout real, incluso si
   alguien marca la casilla administrativa. No basta con compilar o que el catálogo responda.
8. **Activación posterior:** solo tras autorización expresa, catálogo aprobado, vendedor,
   políticas, pagos, entregas, correo/recuperación y respaldo restaurable verificados,
   configurar privadamente `ZUMA_LIVE_SALES_ENABLED=true` y habilitar solicitudes en el panel.
   El servidor vuelve a comprobar las condiciones al cotizar y registrar.

Recuperación: detener admisión de solicitudes (`ZUMA_LIVE_SALES_ENABLED=false`), conservar
pedidos ya recibidos, inspeccionar resultados inciertos y recuperar el despliegue previo.
No restaurar una base sobre pedidos nuevos ni borrar inventario, pagos o Storage para
revertir código. La copia de seguridad actual de desarrollo no sustituye un plan productivo.
