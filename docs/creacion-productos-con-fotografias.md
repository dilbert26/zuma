# Creación de productos con fotografías en un guardado

## Estado de esta entrega

Preparación **local** del contrato 4 para **zuma-development**, referencia
**emdbwbiybqbotwdtlula**. No se ha aplicado 0004, conectado con Supabase, modificado
el bucket ni actualizado la instancia manual del puerto 3001 durante esta entrega.
Las pruebas utilizan archivos sintéticos, el repositorio SQL real sobre un adaptador
en memoria y Storage simulado. No certifican transacciones, permisos, concurrencia
ni recuperación en PostgreSQL real. La prueba HTTP usa un puerto efímero de localhost.
La verificación manual en navegador contra el nuevo esquema permanece pendiente.

El contrato 2 conserva catálogo sin Storage; el 3 conserva la galería de edición y
el guardado previo del borrador. **Solo el marcador 4 exacto** habilita la creación
con fotografías pendientes. Cambiar únicamente el marcador sin aplicar y comprobar
0004 no es un procedimiento de activación válido.

## Formulario y protocolo

En `/admin/productos/nuevo`, el contrato 4 permite seleccionar hasta ocho JPG, PNG
o WebP, cada uno de hasta 5.000.000 bytes. Las vistas previas son URLs locales de
objetos del navegador; no hay subida al seleccionar ni campo manual de URL. Se
puede quitar, reordenar y describir las imágenes. La primera será la principal.
Las URLs locales se revocan al quitar imágenes o desmontar el componente.

Un único botón **Guardar producto** coordina varias solicitudes protegidas:

1. `POST /api/admin/product-creations` registra una intención con UUID estable,
   datos de producto, variantes y manifiesto de imágenes originales: UUID, SHA-256,
   bytes, MIME y texto alternativo. Exige sesión reciente y origen autorizado.
2. Una transacción crea un producto **borrador**, sus variantes, auditoría y la
   operación `pending`. La huella canónica vincula todos los datos; ordenar las
   fotografías cambia la intención. Las variantes se ordenan por SKU para calcular
   la huella, independientemente del orden de consulta SQL.
3. Por cada archivo, `POST ...?action=upload&id=UUID&photo=UUID` compara su contenido
   con el manifiesto, lo decodifica con sharp y conserva los límites actuales.
   Normaliza a WebP y confirma una fila `product_photos.pending` **antes** de hacer
   I/O en Storage. La ruta fija es `products/UUID-PRODUCTO/UUID-FOTO.webp`.
4. Una transacción breve confirma una reserva temporal con UUID y vencimiento de
   120 segundos. Se libera el cliente y todos los bloqueos SQL **antes** de realizar
   cualquier llamada a Storage. Una lectura autenticada comprueba si ya existe
   exactamente ese objeto. Solo `NoSuchKey` inequívoco permite subir. No hay upsert.
   Si se pierde la respuesta del POST, una lectura verifica bytes y SHA-256; nunca
   se sobrescribe el objeto ni se repite automáticamente una subida incierta.
   Antes y después de cada llamada se comprueba el token en una transacción breve.
   Solo se libera la reserva tras verificar el archivo completo y conservar el token.
5. `POST ...?action=finish&id=UUID` verifica todos los objetos, relee el borrador y
   compara su huella y metadatos bajo bloqueo. Una transacción asocia las fotografías
   en su orden, fija la principal, aplica el estado solicitado, registra auditoría
   y marca la operación `completed`. No hay red en esta última transacción.

Solo una respuesta `completed` permite comunicar éxito y abrir la edición. Borrador
sin fotografías es válido; publicado requiere fotografía y variante activa, además
de categoría/marca válidas. Las reglas se comprueban otra vez al finalizar.
El doble clic se bloquea de inmediato en el formulario; el servidor conserva la
idempotencia aunque lleguen dos solicitudes. No se confía en el bloqueo visual.

## Recuperación y aislamiento

La operación pertenece al administrador que la inició. Cada transacción vuelve a
comprobar vínculo y sesión. El UUID por sí solo no autoriza nada. Reintentar con
otro administrador o con datos distintos bloquea la operación; no sustituye su
manifiesto. Se usa `pg_try_advisory_xact_lock` por UUID y bloqueo de producto.
Los bloqueos se liberan al terminar cada transacción; no permanecen abiertos durante
la red. La reserva temporal es un registro durable, no un bloqueo PostgreSQL ni una
conexión retenida. Una operación ocupada devuelve un error controlado y no se
reintenta automáticamente. No se permite finalizar mientras conserve una reserva,
incluso si esta ya venció: primero debe recuperarse y verificarse la transferencia.
Un reintento tras 120 segundos obtiene un token distinto para el mismo archivo.
El proceso anterior no puede liberar la nueva reserva ni confirmar una escritura
SQL con su token vencido. El reloj de PostgreSQL determina la vigencia.

Si falla una subida o la confirmación final, el producto sigue siendo borrador y
la operación conserva el seguimiento de sus objetos. No se borran archivos como
compensación ante resultados inciertos. La edición normal y las escrituras de la
galería quedan bloqueadas para ese producto mientras exista su creación pendiente.
Los productos anteriores y sus referencias HTTPS siguen usando la edición habitual.

Para continuar una creación interrumpida:

1. Volver a iniciar sesión si dejó de ser reciente. Abrir el producto borrador en
   el panel y seguir **Continuar la misma creación**, o usar el enlace mostrado por
   el formulario: `/admin/productos/nuevo?operation=UUID`.
2. El servidor recupera los datos desde el producto, variantes y manifiesto durable.
   No se habilita la modificación de esa intención. El navegador guarda únicamente
   su UUID en `sessionStorage`, nunca archivos, costos, credenciales ni cookies.
3. Si faltan archivos en Storage, volver a seleccionar exactamente los originales.
   Una lectura de verificación puede confirmar archivos que ya se subieron sin
   reenviarlos. Si falta alguno, finalizar permanece bloqueado y permite continuar.
   Tras una transferencia interrumpida, esperar el vencimiento de la reserva y
   volver a seleccionar ese archivo, aunque ya exista en Storage. Esto permite
   confirmar sus bytes y liberar una reserva abandonada sin repetir la subida.
4. Una operación ya completada devuelve el mismo producto y no revierte ediciones
   posteriores. Un COMMIT incierto se investiga mediante lectura con el mismo UUID;
   no se inicia automáticamente otro producto ni se repite una escritura a ciegas.

No existe eliminación automática de operaciones abandonadas. Una limpieza futura
deberá inventariar operación, producto y objetos exactos y recibir autorización.
No borrar por antigüedad ni reutilizar una operación para corregir otros datos.

## Migración propuesta y permisos

Archivo nuevo: `src/db/migrations/0004_product_creation_operations.sql`.
SHA-256 revisable:
`a4f9b710584f3c885eb0638ccc8528843eb7e963b791ac93345a9bb03fda05a9`.
0001, 0002 y 0003 permanecen sin modificar.

La única tabla nueva es `zuma.product_creation_operations`:

- UUID primario y producto único, claves foráneas a producto e identidad
  administrativa con `ON DELETE RESTRICT`.
- Administrador, SHA-256 de la intención, estado final solicitado y manifiesto
  acotado a ocho fotografías y 16.384 bytes de JSON.
- Estado `pending` o `completed`, marcas temporales y coherencia de finalización.
- Token UUID de transferencia y vencimiento, ambos nulos o ambos presentes. Una
  operación completada no puede conservar transferencia. No son credenciales de
  acceso a Storage: cada uso exige autorización y pertenencia de la operación.
- Índice parcial por administrador y fecha para las operaciones pendientes.

No almacena binarios, credenciales, cookies ni copias de costos o datos del producto.
La validación estricta del manifiesto rechaza propiedades arbitrarias. El servicio
crea borradores y variantes en las tablas comerciales existentes.

Permisos exactos de `zuma_app` sobre la tabla nueva, después de revocar todos los
permisos previos de `PUBLIC` y del rol:

| Permiso                                               | Alcance                                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| SELECT                                                | Tabla                                                                                        |
| INSERT                                                | `id`, `administrator_id`, `product_id`, `request_sha256`, `desired_status`, `photo_manifest` |
| UPDATE                                                | `state`, `updated_at`, `completed_at`, `transfer_token`, `transfer_expires_at`               |
| DELETE, TRUNCATE, REFERENCES, TRIGGER, DDL, concesión | Ninguno                                                                                      |

No cambia roles, RLS, bucket, otras tablas ni permisos generales. Las actualizaciones
de archivos/productos reutilizan permisos existentes. La aplicación conserva
`zuma_app`; la migración futura usará la conexión independiente de migraciones.

## Comprobaciones antes de solicitar la aplicación remota

1. Autorizar expresamente el destino **emdbwbiybqbotwdtlula**; comprobar de nuevo
   identidad y TLS 1.3 verificado en ambos tramos, contrato 3 exacto y sus tres
   huellas. Verificar que no exista la tabla 0004 ni objetos inesperados.
2. Verificar SHA-256 del archivo 0004, propietario y privilegios efectivos de
   esquema, rol y tabla, incluidos privilegios heredados y concesiones por columna.
   Revisar las restricciones de la tabla nueva y los límites de Storage vigentes.
3. Coordinar una ventana sin escrituras administrativas; registrar una comparación
   segura de las doce tablas actuales, sin imprimir datos personales ni secretos.
   Comprobar también el commit de la copia 3001: una versión que solo admite
   contratos 2/3 bloqueará el panel cuando el marcador pase a 4. Recomendar una
   autorización separada para actualizar primero a este código compatible con 3/4
   y verificarlo todavía con 3. Si se elige aplicar la migración antes de actualizar
   el servidor, acordar esa indisponibilidad temporal; nunca omitir la validación.
4. Aplicar el cuerpo de 0004 y el marcador exacto
   `DEVELOPMENT_CREATION_SCHEMA_MARKER` **en una única transacción**, bajo el bloqueo
   de migración. El ejecutor deberá separar el BEGIN/COMMIT del archivo: nunca
   ejecutar el COMMIT del archivo antes de verificar e insertar el marcador.
5. Antes del COMMIT, comprobar trece tablas, claves, restricciones e índices
   válidos, permisos efectivos por tabla **y por cada columna**, datos anteriores
   intactos y tabla nueva vacía. SELECT FOR UPDATE debe funcionar con las
   concesiones limitadas de UPDATE. Ante discrepancia: ROLLBACK y detenerse.
6. Hacer una lectura independiente tras COMMIT. Si el resultado es incierto,
   inspeccionar contrato y estructura antes de considerar cualquier reintento.
   No degradar el marcador a 3 ni borrar la tabla para simular una reversión.
7. Confirmar la actualización reversible autorizada de la copia 3001 y autorizar pruebas
   reales con recursos sintéticos identificados. Verificar publicación, aislamiento,
   concurrencia real, pérdidas de respuesta y eliminación independiente de todos
   los recursos de ensayo. La limpieza del ledger requerirá la conexión de pruebas
   autorizada: `zuma_app` no puede borrar operaciones ni productos.

Los fixtures remotos históricos del catálogo reconocen solo contratos 1/2 y
permanecen cerrados ante contratos desconocidos. Antes de reusarlos en contrato 4
deberán ampliarse con validación exacta de tablas, huellas y privilegios por columna;
no ejecutar esas pruebas esperando que acepten automáticamente el nuevo esquema.

## Límites y pruebas pendientes

- PostgreSQL y Storage no comparten transacción. Un objeto rastreado puede quedar
  pendiente; no se promete atomicidad distribuida ni disponibilidad tras un borrado
  externo al protocolo desde el panel del proveedor.
- No se mantiene una transacción o conexión SQL durante Storage. Cada llamada de
  red conserva sus límites actuales; la reserva dura 120 segundos y no se renueva
  automáticamente. Si vence, el producto permanece pendiente y la recuperación
  utiliza otro token. Siguen vigentes los límites SQL de tres segundos para bloqueos
  y diez por sentencia. Verificar los límites efectivos del proveedor sin cambiarlos.
- Un timeout HTTP no demuestra que el proveedor haya cancelado una petición. Los
  tokens controlan las escrituras SQL y se revalidan alrededor del I/O; no son un
  mecanismo de fencing de Supabase Storage. Las rutas inmutables, bytes esperados
  y ausencia de upsert impiden crear otra fotografía en un reintento. No se promete
  eliminar toda carrera con una petición externa tardía o un borrado fuera del flujo.
- La autenticación reciente actual sigue siendo obligatoria; una conexión lenta
  o varias fotos pueden requerir volver a iniciar sesión y continuar la operación.
- Un cambio futuro de sharp o del algoritmo de normalización debe revisar la
  recuperación de operaciones abiertas; no sobrescribir un objeto con otros bytes.
- El adaptador de pruebas serializa transacciones y simula el bloqueo ocupado.
  No demuestra la semántica real del aislamiento o los bloqueos de PostgreSQL.
- No se añadió un ejecutor automático de migraciones ni una limpieza remota. Tampoco
  se certifica el nuevo flujo en Windows/Linux o navegador por compilar solamente.

Pruebas locales: `npm run test:unit` incluye `product-creation.test.mjs`. Comprueba
creación de una/tres/ocho imágenes, orden/principal, borrador sin fotos, publicación,
rollback, respuestas perdidas, reintentos, doble petición, aislamiento, errores de
archivo, autenticación, CSRF con NextRequest real, respuesta incompleta y un flujo
HTTP de localhost. El formulario se renderiza con React y fixtures sintéticos.
Las pruebas existentes de galería, catálogo y demostración se conservan.
