# Lanzamiento comercial de Zuma

Esta entrega conserva el diseño aprobado. No publica ni autoriza cambios sobre
Vercel o el proyecto PostgreSQL original. La candidata local no equivale a una
aceptación en el alojamiento productivo.

## Datos del propietario

1. WhatsApp comercial con código de país, correo de contacto y nombre comercial.
2. Métodos habilitados: transferencia, QR y/o efectivo; instrucciones, titular y
   datos destinados expresamente a ser públicos. Imagen QR HTTPS y condiciones.
   Nunca contraseñas bancarias, tarjetas, tokens ni credenciales del banco.
3. Zonas de entrega, costo en Bs por opción, plazos, condiciones y lugar/horarios
   de recojo. Cada zona con tarifa diferente puede ser una opción de entrega.
4. Textos aprobados de privacidad, compra, entregas, cancelaciones y devoluciones;
   contacto y plazos de atención. No publicar textos sintéticos como políticas reales.
5. Precios de venta y existencias iniciales comprobadas por variante. Los costos
   de adquisición son privados y no se envían al catálogo ni a las notificaciones.
6. Aprobación del destino de producción, plan comercial de Vercel, correo de
   recuperación y responsable/destino de respaldos. No enviar claves por chat:
   se configurarán por un canal privado una vez autorizado el destino.

Los puntos 1–5 se administran desde Configuración, Políticas, Productos e Inventario.
Seleccionar un pago manual no significa que se haya recibido dinero. Las solicitudes
pendientes no reservan unidades; confirmar reserva y despachar registra la salida.

## Candidata local y aceptación

La prueba `tests/integration/launch-web.test.mjs` compila una copia temporal y
ejecuta los controladores y componentes reales, con Better Auth, PostgreSQL y
Storage reales de desarrollo. Solo se sustituyen en esa copia los proveedores de
runtime y Storage para apuntar al esquema sintético; nunca se publica esa copia.
No omite TypeScript, autenticación, CSRF, validaciones ni transacciones.
El ingreso de ensayo reproduce la IP confiable de Vercel desde el socket loopback
y sobrescribe cabeceras del cliente; no se relaja el control productivo de IP.

Utiliza una cuenta sintética, un perfil nuevo de Chrome y un puerto loopback
efímero, sin usar la cuenta o sesión del propietario. El comprador añade al carrito,
recarga, completa el checkout y recupera la constancia. Las operaciones HTTP
administrativas verifican reserva, pago manual y despacho idempotentes. La limpieza
comprueba la ausencia del objeto propio y del esquema y la integridad original.

Ejecutar únicamente con autorización vigente para el proyecto de desarrollo:

```powershell
$env:ZUMA_RUN_COMMERCE_INTEGRATION = 'emdbwbiybqbotwdtlula'
try {
  node --conditions=react-server --test tests/integration/launch-web.test.mjs
} finally {
  Remove-Item Env:ZUMA_RUN_COMMERCE_INTEGRATION -ErrorAction SilentlyContinue
}
```

Requiere Chrome instalado en Windows; no instala navegadores ni dependencias.
El correo permanece desactivado y no se efectúan cobros ni entregas reales.
La compilación canónica se verifica aparte, desde el índice Git y sin los dos
adaptadores de ensayo, archivos privados o conexiones PostgreSQL.

Resultado del recorrido integral del 27 de noviembre de 2026: siete pruebas,
cero fallos y cero omitidas; 198,5 segundos incluyendo preparación y limpieza.
Se comprobó pago manual idempotente, reserva, despacho, rechazo de inventario
negativo y revocación efectiva al cerrar sesión. No se efectuaron cobros reales.

El manifiesto `docs/releases/commerce-rc-2026-11-27.json` identifica mediante
SHA-256 los 180 archivos de aplicación/configuración de esta candidata. Su commit
base es la procedencia anterior a la corrección, no el futuro SHA del commit que
lo contiene. La versión publicada de Vercel y la instancia 3001 no se actualizan
con esta entrega. La candidata aún necesita aceptación en el alojamiento autorizado.

## Publicación controlada, pendiente de autorización

1. Revisar el commit y el manifiesto de la candidata, con Git limpio. El escaneo
   de secretos debe corresponder al mismo índice que se confirma.
2. Identificar y autorizar el destino productivo. El código actual rechaza tanto
   desarrollo como el proyecto original protegido. No basta con introducir una URL:
   requiere revisar y autorizar el destino y su contrato antes de habilitarlo.
3. Preparar un lote productivo revisable con respaldo y recuperación. Las migraciones
   existentes y su ejecutor están fijados a desarrollo: no ejecutarlos sobre otra
   base ni cambiar un marcador para fingir que la estructura está instalada.
4. Verificar estructura, permisos de zuma_app, TLS de ambos tramos, bucket, cuotas
   y credenciales independientes. No copiar cuentas, sesiones ni claves de desarrollo.
5. Configurar variables privadas para Preview y su origen HTTPS exacto. Mantener
   separados Preview y Production; evitar Preview conectado a datos productivos.
6. Solo tras autorización, publicar Preview en el proyecto existente `zumas`, desde
   el commit y lockfile revisados. No hacer push mientras no se haya comprobado si
   activa despliegues automáticos. No promover ni sustituir el sitio existente.
7. Verificar el circuito completo allí con datos de aceptación, cookies Secure,
   logout efectivo, fotografías, concurrencia, correo y límites de ejecución.
8. Completar configuración comercial y respaldos/restauración, revisar la aceptación
   y obtener autorización expresa antes de promover Production o abrir pedidos.

## Compatibilidad de alojamiento

`engines.node` fija 24.x, tanto en package.json como en el lockfile. Vercel puede
actualizar los minor/patch; su versión efectiva se comprueba en Preview. No se cambió
la configuración remota. Fuente: [Node en Vercel](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions).

Los controladores comerciales declaran un máximo de 60 segundos. Next.js con Cache
Components utiliza Node por defecto: no se añade una declaración runtime incompatible.
La configuración del proveedor y el build deben confirmar el límite efectivo.
Fuente: [duración en Vercel](https://vercel.com/docs/functions/configuring-functions/duration).

El pool productivo empieza con una conexión por instancia; conserva Session pooler
o conexión directa con TLS verificado. Los timeouts de lectura, sentencia, bloqueo
y transacción inactiva son acotados. No se cambia a Transaction pooler porque la
autenticación usa search_path de sesión. Antes de lanzar, medir concurrencia y
presupuesto total de conexiones; una instancia local no certifica el escalado.
Fuente: [conexiones Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres).

Las subidas productivas conservan 4 MB para el límite habitual de 4,5 MB de Functions;
no se activa la beta de 20 MiB ni prestaciones con costo. `.vercelignore` excluye
archivos privados y herramientas locales de mantenimiento. No se incluyen secretos
de desarrollo en el paquete. Fuente: [límite de cuerpo](https://vercel.com/docs/errors/function_payload_too_large).

Vercel Hobby es para uso personal no comercial; se debe confirmar un plan apto y
sus costos antes de operar. No se ha consultado ni cambiado la facturación del
propietario. Fuente: [plan Hobby](https://vercel.com/docs/plans/hobby).

## Recuperación

Ante fallo del lanzamiento, conservar la demostración y deshabilitar nuevas
solicitudes antes de intervenir. Un COMMIT incierto se consulta, no se repite a ciegas.
Volver únicamente a código compatible con el contrato activo; nunca borrar pedidos,
pagos o tablas para revertir código. Mantener las configuraciones privadas separadas.

Antes de ventas reales: respaldo diario, retención de 30 días, fotografías incluidas
y restauración ensayada en otro destino autorizado. Los respaldos de PostgreSQL no
incluyen los objetos de Storage. El plan Free no acredita por sí mismo esos requisitos.
Fuente: [respaldos Supabase](https://supabase.com/docs/guides/platform/backups).

El proveedor/remitente de correo y el destino de los respaldos siguen pendientes;
no se considera comprobada la entrega de mensajes ni una restauración no ejecutada.
