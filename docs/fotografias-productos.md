# Fotografías de productos · módulo local de desarrollo

Para la preparación local del guardado único con fotografías antes del primer
guardado y su **contrato 4 todavía no aplicado**, consultar
[Creación de productos con fotografías](creacion-productos-con-fotografias.md).
Este documento conserva la planificación original de activación de 0003; sus
afirmaciones de recursos pendientes corresponden a aquella entrega, no a una
nueva inspección remota. El flujo de edición existente continúa sin cambios.

## Estado y alcance

Implementación local para **zuma-development**, referencia **emdbwbiybqbotwdtlula**.
No se ha creado un bucket, leído una clave real de Storage, aplicado 0003 ni subido
un archivo remoto. Las pruebas usan imágenes sintéticas y persistencia simulada.
Esto no certifica la integración real con Supabase ni la interfaz en un navegador.
La demostración publicada y el servidor manual aislado permanecen sin actualizar.

El propietario autorizó Storage expresamente: se utiliza únicamente su API HTTP
de objetos mediante fetch del servidor. PostgreSQL continúa con pg y SQL
parametrizado; no se incorporan Supabase SDK, Supabase Auth ni PostgREST.

## Arquitectura y flujo

- En contrato 3, primero guardar el producto como borrador. La galería se gestiona
  en su edición. El contrato 4 prepara la alternativa de guardado único documentada arriba.
- Hasta ocho registros por producto, incluidas operaciones pendientes. Fotografías
  compartidas por las variantes. La posición cero es la principal.
- JPG, PNG y WebP de hasta **5.000.000 bytes** cada uno. El servidor limita la lectura
  y comprueba la longitud declarada; no confía en el nombre o MIME del navegador.
- sharp 0.35.5, previamente instalado por Next y ahora dependencia directa, decodifica
  la imagen, limita a 20 millones de píxeles y rechaza formatos ajenos y animaciones.
  Convierte a WebP, corrige orientación, reduce a 2048 px y elimina metadatos.
  Solo esos bytes normalizados se suben. Máximo dos decodificaciones por proceso,
  tiempo de procesamiento de diez segundos; lectura quince y llamadas Storage veinte.
- El nombre original no se envía: products/UUID-PRODUCTO/UUID-FOTO.webp. No hay upsert.
- Origin y Host conservan la validación estricta. El permiso de MIME de imagen solo
  se aplica al endpoint de subida; autenticación y catálogo siguen exigiendo JSON.
- Cada petición exige sesión administrativa, y cada modificación autenticación
  reciente. La transacción vuelve a comprobar el vínculo y sesión, y bloquea el
  producto para serializar cambios. No se usa conexión administrativa en la aplicación.
- GET, POST, PATCH y DELETE en /api/admin/products/ID/photos. La clave no sale del
  servidor. La API devuelve datos públicos de galería, mensajes controlados y no-store.
- El progreso representa navegador→servidor. El 100% no significa guardado; solo un
  201 tras verificar Storage y confirmar el vínculo actualiza la galería como éxito.

## Integridad, fallos y recuperación

Una fila pending se confirma antes de llamar a Storage. Después de subir se relee
el objeto mediante la API autenticada y se comparan longitud y SHA-256 con los bytes
normalizados. Solo entonces una transacción lo vincula y actualiza la principal y
la auditoría. La respuesta de subida también debe contener la clave exacta esperada.

Un fallo de red, auditoría, lectura o COMMIT deja una operación pendiente. Nunca se
borra un objeto como compensación automática ante un COMMIT incierto. Recargar la
galería antes de reintentar: «Verificar y recuperar» comprueba de nuevo el objeto y
vincula de forma idempotente; «Limpiar pendiente» permite retirarlo expresamente.
No hay reintentos automáticos ni una limpieza remota programada sin autorización.

Eliminar primero desvincula en PostgreSQL y cambia a deleting; después borra en
Storage y relee el objeto mediante el endpoint autenticado fijo. Solo acepta una
respuesta JSON acotada con **NoSuchKey**: HTTP 404 (statusCode ausente o 404), o
HTTP 400 con statusCode exactamente 404, numérico o cadena. El segundo caso es
el envoltorio REST observado y previsto por el [manejador oficial de Storage](https://github.com/supabase/storage/blob/master/src/http/error-handler.ts).
Un estado contradictorio, error de permisos, NoSuchBucket, otro código, cuerpo
inválido o fallo de red mantiene el bloqueo. Un DELETE fallido tampoco confirma
ausencia de una eliminación: la aceptación corresponde exclusivamente al GET
posterior al DELETE exitoso, nunca a cualquier HTTP 400 ni a un mensaje de texto.
El guardado único preparado para contrato 4 reutiliza el mismo reconocimiento
estricto en su lectura previa a la subida: confirma ausencia, no una eliminación.
Solo entonces elimina la fila de seguimiento. Un fallo deja deleting visible y
recuperable. «Limpiar pendiente» vuelve a autorizar y ejecutar el protocolo; puede
finalizar una fila deleting cuyo objeto ya no exista, sin duplicar la auditoría
de desvinculación ni recuperar su contenido. «Verificar y recuperar» sigue
reservado a subidas pendientes. No hay reintentos automáticos.
Eliminar la última imagen de un producto publicado se bloquea: primero
despublicarlo. Para reemplazar, subir y elegir la nueva principal antes de retirar
la anterior. Las permutas usan unicidad diferida dentro de una única transacción.
Las verificaciones autenticadas piden contenido sin caché. Las copias públicas que
ya tengan navegadores o CDN pueden sobrevivir al borrado durante su TTL; no se
promete revocación inmediata de copias ni eliminación de versiones del proveedor.

Revisión operativa propuesta: revisar pendientes de más de 24 horas y fallos de
borrado desde cada producto. Antes de una limpieza masiva futura, inventariar por API
los objetos del prefijo y contrastar con PostgreSQL; presentar candidatos y autorizar
cada eliminación. No borrar por antigüedad solamente. Un objeto no registrado por
operaciones externas requiere investigación manual. No manipular storage.objects
por SQL: sus filas no son los bytes almacenados.

La garantía depende de que no se borren objetos desde el panel del proveedor fuera
de este protocolo. Tampoco existe transacción distribuida entre PostgreSQL y Storage.
Un administrador debe revisar visualmente las fotografías: decodificarlas y quitar
EXIF no elimina datos privados que estén dibujados dentro de la propia imagen.

## Compatibilidad y contrato SQL

Las referencias HTTPS anteriores siguen funcionando sin descargarse desde el
servidor, ni copiarse automáticamente. Crear y editar productos utiliza únicamente
la galería; no hay campos para introducir URL o editar referencias externas.
Las referencias anteriores se muestran como vista previa de solo lectura dentro
de la galería. Guardar los datos del producto conserva la principal leída por el
servidor bajo bloqueo, incluso si el navegador envía una referencia desactualizada.
Un producto nuevo se guarda primero como borrador sin fotografía. Una primera
subida sustituye la referencia anterior como principal y no borra
su archivo externo. Para migrar, obtener una copia propia/autorizada y subirla desde
la computadora; revisar la nueva publicación antes de retirar el alojamiento viejo.

0001 y 0002 permanecen inmutables. **0003_product_photos.sql está pendiente**: crea
solo zuma.product_photos, sus restricciones, índices y permisos de tabla a zuma_app.
No modifica storage, roles ni otras tablas. Exige el marcador exacto de contrato 2
del proyecto de desarrollo y usa un bloqueo transaccional de migración.

El runtime acepta el contrato 2 para conservar el funcionamiento actual. Solo el
contrato 3 revisado habilita consultas a la tabla nueva. El contrato 3, con las tres
huellas, está fijado en src/config/development-schema.ts. El guardado de catálogo
con galería activa conserva la principal del servidor y rechaza referencias
manuales a objetos no vinculados de nuestro bucket.

## Activación pendiente de autorización

1. Autorizar exclusivamente **emdbwbiybqbotwdtlula**. Revalidar identidad, TLS en
   ambos tramos, marcador 2, huella SQL, permisos y ausencia de objetos inesperados.
   Revisar el SQL y aplicarlo con la conexión independiente de migraciones en una
   única transacción, sin BEGIN/COMMIT anidados. Antes del COMMIT, verificar la nueva
   tabla, índices, restricciones, permisos y las once tablas anteriores; actualizar
   el comentario del esquema al valor exacto DEVELOPMENT_PHOTO_SCHEMA_MARKER dentro
   de esa transacción. Si no se verifica, ROLLBACK; COMMIT incierto no se repite.
2. Autorizar crear **un bucket zuma-product-images** en ese mismo proyecto:
   public=true, file_size_limit=5000000, allowed_mime_types=[image/webp]. El servidor
   acepta tres formatos de entrada pero solo almacena WebP. Comprobar que el límite
   global sea suficiente y que las cuotas disponibles permitan la prueba, sin cambiar
   el plan ni aceptar cargos. Revisar versionado y retención antes de habilitarlos.
3. No crear políticas de escritura para anon ni authenticated. El bucket público
   permite leer por URL, no escribir sin autorización. Better Auth no es Supabase Auth;
   auth.uid() no representa al administrador de Zuma. El servidor será el único canal
   de escritura. Aprobar expresamente el uso de una clave moderna sb_secret_ exclusiva de
   este proyecto: resuelve al rol service_role, **omite RLS y tiene privilegios más amplios que un bucket**. Esta
   limitación exige confianza en el backend y protección/rotación de la clave; no se
   presenta como una credencial limitada por RLS al administrador.
   Antes de activar, revisar RLS y las políticas ya existentes en storage.objects:
   una regla global podría conceder escritura al bucket nuevo. Si hay alguna que lo
   permita, detenerse y presentar una corrección específica para autorización, sin
   alterar políticas de otros servicios ni asumir que la ausencia de reglas nuevas
   equivale a denegación efectiva.
4. El propietario configura localmente .env.zuma-storage.local, ignorado por Git,
   mediante editor privado. Exactamente tres variables, sin valores de ejemplo reales:
   ZUMA_DEV_STORAGE_PROJECT_REF, ZUMA_DEV_STORAGE_ENABLED y ZUMA_DEV_STORAGE_SECRET_KEY.
   Las dos primeras contienen la referencia autorizada y true. La tercera será la
   clave moderna sb_secret_ del proyecto de desarrollo. No usar la del proyecto original,
   NEXT_PUBLIC, argumentos de terminal ni un archivo versionado. No reutilizar una
   conexión administrativa PostgreSQL. Restringir ACL al propietario, SYSTEM y
   administradores en Windows, o modo 600 en Linux, antes de escribir la clave y
   comprobar los permisos antes de activar. El lector rechaza enlaces y cambios de
   archivo; no valida automáticamente la DACL. Esa revisión es un requisito pendiente.
   Solo se admite la clave moderna; la variable SERVICE_KEY anterior y los JWT
   heredados se rechazan, sin fallback. El filtro local exige prefijo sb_secret_,
   22 caracteres Base64URL, un separador y 8 caracteres Base64URL de checksum:
   41 caracteres en total. Este es el [formato oficial documentado por Supabase](https://supabase.com/docs/guides/self-hosting/self-hosted-auth-keys#new-api-keys-format),
   compartido por su plataforma. El antiguo mínimo de 32 caracteres tras el
   prefijo era incorrecto: el formato oficial tiene 31 y quedaba rechazado antes
   de efectuar la petición. Las pruebas incluyen esa regresión y rechazan
   longitudes, separadores, espacios, Unicode y controles no admitidos.
   La estructura no autentica la clave ni verifica su checksum: esa garantía
   corresponde al servicio. Si cambia el formato oficial, requiere revisión.
   No se recorta ni transforma el valor.
   Es opaca: no contiene claims verificables de proyecto, rol o caducidad.
   El propietario deberá comprobar su procedencia en API Keys del proyecto exacto;
   tras autorizar acceso remoto, verificar primero el acceso de solo lectura al
   bucket esperado en el endpoint fijo. Una clave de otro proyecto debe rechazarse
   por Supabase; no se intenta descubrir su proyecto ni usar otro destino.
   Todas las solicitudes usan únicamente el encabezado apikey, nunca Authorization
   Bearer, parámetros de URL ni cookies del navegador. El endpoint y bucket están
   fijados en código, no son configurables y las redirecciones se rechazan.
   La configuración se carga después de validar la sesión administrativa de Better
   Auth; las escrituras exigen autenticación reciente y Origin/Host autorizados.
   Una credencial dedicada facilita su revocación, pero no limita sus privilegios
   a este bucket. La protección del archivo, del proceso y del backend es esencial.
5. Revisar y autorizar la actualización de la copia local de ejecución, incluyendo
   archivos nuevos y dependencia sharp, sin tocar la demostración de Vercel. La
   configuración de Storage se lee por petición autorizada, sin cambio de .env admin.
6. Autorizar pruebas reales con imágenes sintéticas: carga, verificación de hash,
   orden, principal, publicación, eliminación y recuperación. Comprobar que anon no
   pueda escribir/listar y que una petición sin sesión no cargue la clave. Revisar
   el contrato de errores efectivo; respuestas legacy ambiguas conservan deleting y
   bloquean, nunca se interpretan como eliminación confirmada.

No se ha realizado ninguno de estos pasos remotos. Para revertir la activación,
deshabilitar el acceso a Storage y conservar las URLs públicas necesarias: no borrar
bucket, tabla ni volver el marcador a 2 si ya hay referencias. Planificar por separado
una reversión conservadora y revisada.

## Pruebas y limitaciones

npm run test:unit incluye product-photos.test.mjs. Usa imágenes creadas en memoria,
sharp real, NextRequest real, repositorio SQL con un ejecutor simulado y Storage
inyectado. Se comprueban rollback, fallos de auditoría, concurrencia simulada, cuerpo
acotado, autorización, ausencia de claves en vistas y estados de recuperación.
Las pruebas HTTP arrancan Next en copias temporales sin credenciales y con pg bloqueado.

No se han ejecutado 0003 ni pruebas de integración PostgreSQL/Storage reales. No hay
prueba visual automatizada del selector, progreso o reordenación en un navegador.
Windows es el entorno local de esta entrega; los nuevos códecs no están verificados
en Linux. La memoria nativa del decodificador y el tiempo de la red requieren medición
con imágenes representativas antes de producción.

El límite de 5 MB se propone para desarrollo local. Vercel mantiene un límite por
defecto de 4,5 MB por función y ofrece una ampliación optativa en beta. No se ha
habilitado ni se presupone disponible: revisar transporte/límite antes de una futura
publicación. Este módulo sigue desactivado en Vercel y no cambia la demostración.

Fuentes oficiales consultadas:

- [Límites de Storage](https://supabase.com/docs/guides/storage/uploads/file-limits).
- [Subida estándar y no sobrescritura](https://supabase.com/docs/guides/storage/uploads/standard-uploads).
- [Acceso y privilegios de service keys](https://supabase.com/docs/guides/storage/security/access-control).
- [Claves modernas y encabezado apikey](https://supabase.com/docs/guides/getting-started/api-keys).
- [Migración de claves heredadas](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys).
- [Errores de Storage](https://supabase.com/docs/guides/storage/debugging/error-codes).
- [Constructor y límites de sharp](https://sharp.pixelplumbing.com/api-constructor/).
- [Límite de Vercel](https://vercel.com/docs/errors/function_payload_too_large).

Actualizar esta documentación con resultados reales después de autorizar la activación.
