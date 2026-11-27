# Tienda comercial de Zuma

## Flujo y límites

La tienda real requiere `ZUMA_SHOP_ENABLED=true`; sin esa activación permanece la
demostración. El modo real consulta PostgreSQL y nunca sustituye errores por productos
ficticios. Catálogo, variantes, galería, carrito, checkout y constancia comparten los
importes en centavos y las validaciones del servidor. Los costos de adquisición no
forman parte de las proyecciones públicas.

El carrito guarda únicamente variantes y cantidades durante 30 días sin actividad.
Los precios y existencias se actualizan al recuperarlo. El servidor vuelve a cotizar
antes de registrar una solicitud. La constancia se recupera con una prueba aleatoria
privada del navegador; no se consulta por un número de pedido adivinable.

Cada registro utiliza una operación UUID y una huella de la solicitud. Un reintento
idéntico recupera el mismo pedido; datos diferentes con la misma operación se bloquean.
El navegador conserva la referencia antes de enviar y limpia el carrito únicamente
después de confirmar que el pedido existe. No se guardan datos personales del cliente
en localStorage.

## Inventario y pagos

- Una solicitud pendiente no reserva existencias.
- Confirmar vuelve a validar precios y disponibilidad y reserva dentro de una
  transacción. Los bloqueos de variantes siguen un orden estable.
- Despachar descuenta la cantidad física y libera la reserva en la misma transacción.
- Cancelar una solicitud confirmada libera su reserva, sin aumentar la cantidad física.
- Los ajustes exigen motivo, mantienen el historial y no comprometen reservas existentes.
- Elegir transferencia, QR o efectivo no registra un pago. El administrador confirma
  importes recibidos mediante un libro de pagos inmutable e idempotente.
- La cancelación no reembolsa dinero automáticamente. Debe coordinarse cualquier
  devolución antes de cerrar el caso; no se borran pagos históricos.

No se mantienen transacciones abiertas durante llamadas a Storage u otros proveedores.
No hay cobros externos ni números de WhatsApp o cuentas bancarias inventados.

## Administración

Además de productos, fotografías, marcas y categorías:

- `/admin/inventario`: existencias, alertas y movimientos.
- `/admin/pedidos`: solicitudes, detalle, reservas, despacho, cancelación y pagos.
- `/admin/configuracion`: contacto, portada, entrega y métodos manuales de pago.
- `/admin/politicas`: borradores, vista previa y publicación expresa de versiones
  inmutables de las cinco páginas comerciales.

Todas las escrituras exigen sesión administrativa reciente y origen autorizado.
Las operaciones financieras pendientes conservan solamente identificador y huella en
sessionStorage; una respuesta perdida no debe resolverse creando otra operación.

El checkout está deshabilitado inicialmente. Para activarlo se necesitan al menos
un método de entrega y uno de pago activos y las cinco políticas publicadas por el
propietario. Los pedidos conservan las versiones aceptadas y copias de artículos,
precios y condiciones. La apertura de WhatsApp ocurre después del registro y no
demuestra envío del mensaje ni aceptación comercial.

## Contrato 5 y desarrollo

`0005_commerce.sql` es aditiva: crea tablas comerciales vacías y permisos restringidos
por columna. No modifica productos, fotografías, autenticación ni migraciones anteriores.
El ejecutor `scripts/db/apply-commerce.mjs` sin argumentos realiza solo diagnóstico.
`--apply` requiere autorización de infraestructura vigente. Verifica proyecto de
desarrollo, TLS 1.3 en ambos tramos, huellas previas, ausencia de actividad incompatible,
privilegios y conservación de las tablas anteriores. Esquema y marcador se confirman
juntos. Un COMMIT incierto nunca se repite automáticamente.

No utilizar ese ejecutor contra producción. El estado aplicado y los ensayos remotos
se documentarán después de su comprobación real; las pruebas simuladas no los sustituyen.

## Producción y pendientes de aceptación

La configuración productiva se activa expresamente con `ZUMA_ENVIRONMENT=production`,
`ZUMA_ADMIN_ENABLED=true` y `ZUMA_SHOP_ENABLED=true`. Variables privadas de servidor:

- `ZUMA_PRODUCTION_PROJECT_REF`: proyecto independiente revisado para producción.
- `ZUMA_PRODUCTION_RUNTIME_URL`: conexión limitada de zuma_app, puerto 5432, sin opciones
  que sustituyan TLS o el almacén de objetos.
- `ZUMA_PRODUCTION_DATABASE_CA`: CA PEM pública del destino, con verificación habilitada.
- `ZUMA_PRODUCTION_ORIGIN`: origen HTTPS exacto, sin rutas ni credenciales.
- `ZUMA_PRODUCTION_AUTH_SECRET`: clave aleatoria independiente de desarrollo.
- `ZUMA_PRODUCTION_STORAGE_SECRET_KEY`: clave moderna privada de Storage.

No se aceptan el proyecto original protegido ni el de desarrollo como destino
productivo. No hay fallback a DATABASE_URL ni a archivos locales. Antes del lanzamiento
se debe autorizar y preparar el destino productivo vacío, validar el contrato completo,
provisionar allí el administrador y comprobar TLS y cuotas. No copiar cuentas, sesiones,
datos de clientes ni claves de desarrollo.

Los archivos privados no se incorporan a Git ni se envían como propiedades de React.
La clave de Storage sigue siendo privilegiada: solo el servidor la usa después de
autorizar al administrador y para el bucket previsto. La ruta `/api/health` no revela
errores internos, identidades ni configuración.

La indexación continúa desactivada hasta una aprobación de lanzamiento y
`ZUMA_SEARCH_INDEXING=true`. No hay despliegue, push ni modificación del sitio vigente.

Se ejecutaron 13 pruebas reales satisfactorias en un esquema temporal aislado del
proyecto de desarrollo: autenticación, expiración, revocación, fotografía sintética,
checkout idempotente, concurrencia por la última unidad, pagos, reservas, despacho,
restricciones y limpieza. No utilizaron la cuenta del propietario. Los recursos
sintéticos se eliminaron y las huellas del catálogo y de la identidad originales
permanecieron intactas. Estas pruebas no son una ejecución en producción ni una
prueba visual de extremo a extremo desde el navegador.

Siguen pendientes la verificación móvil, el destino productivo autorizado, los datos
comerciales definitivos, proveedor de correo/recuperación, respaldos verificados y
restauración ensayada. Las promociones y la revisión controlada de importes también
necesitan completarse antes de afirmar que se cubre toda la especificación aprobada.
No considerar estos fundamentos una certificación de preparación para vender.
