# Lanzamiento comercial de Zuma

Esta entrega conserva el diseño aprobado. No publica ni autoriza cambios sobre
Vercel o el proyecto PostgreSQL original. La candidata local no equivale a una
aceptación en el alojamiento productivo.

## Configuración operativa auditada — 29/11/2026

Revisión iniciada desde `fc2b8dce9faf55ed1b6a15cc6acd5d0dfb04e818`, sin
reconstruir módulos ni repetir la aceptación comercial anterior. La base consultada
fue exclusivamente `emdbwbiybqbotwdtlula`, con `zuma_app`, TLS 1.3 en ambos tramos,
identidad y migraciones verificadas, dentro de transacciones READ ONLY cerradas.
No se guardaron decisiones comerciales, se leyó una clave de correo ni se contactó
al proveedor. El informe local sin valores personales está en
`output/catalog-import/c18-2026/commercial-review/operational-readiness-2026-11-29.json`.

Estado encontrado: WhatsApp y correo público sin configurar; cero métodos de pago,
entregas o documentos de políticas; registro de solicitudes desactivado. Continúan
1.077 fichas en borrador, 201 con foto principal y cero aprobaciones comerciales.
El destinatario administrativo existe, pero no se mostró su dirección. No existe
el archivo privado de correo; su ausencia se comprobó por metadatos, sin leer secretos.

### Datos del propietario y lugar exacto de registro

Las rutas siguientes corresponden al administrador de desarrollo, normalmente
`http://127.0.0.1:3001`. No representan una configuración ya aplicada en producción.

| Decisión o dato                                                                                       | Lugar existente                                              | Alcance y estado verificado                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nombre, ciudad, teléfono comercial con país y correo público                                          | `/admin/configuracion` → «Datos comerciales y portada»       | WhatsApp admite solo dígitos, sin `+`, espacios ni guiones. El contacto aparece en el pie y el enlace de WhatsApp de la constancia. No se inventa un número. El correo comercial es público; no configura envíos.                                                                                                      |
| Transferencia, QR o efectivo/contra entrega habilitados; nombre e instrucciones                       | `/admin/configuracion` → «Pagos manuales»                    | Cada método tiene «Disponible en checkout». El titular, banco y datos que el propietario autorice como públicos se escriben en «Datos e instrucciones públicos». No introducir claves bancarias. Seleccionar un método nunca marca el pedido como pagado.                                                              |
| Imagen QR bancaria aprobada                                                                           | Mismo formulario → «Imagen HTTPS del QR, si corresponde»     | El método QR exige URL HTTPS. La imagen se muestra en la constancia después de registrar el pedido. No hay cargador específico de QR: primero debe alojarse el archivo mediante un destino público autorizado, con apoyo técnico si es necesario. No usar un producto ficticio para alojarlo.                          |
| Zonas, tarifa exacta en Bs, plazos, dirección y horarios de recojo                                    | `/admin/configuracion` → «Entregas»                          | Crear una opción por zona/tarifa y completar «Zona, lugar o instrucciones». Elegir domicilio o recojo. No existe cálculo automático geográfico: la cobertura y la opción elegida deben revisarse al atender la solicitud.                                                                                              |
| Textos definitivos de privacidad, compra, entrega/recojo, cancelación y cambios/devoluciones          | `/admin/politicas`                                           | Cinco documentos: `privacidad`, `condiciones`, `entregas`, `cancelaciones`, `devoluciones`. Guardar borrador, previsualizar y «Publicar expresamente». El enlace «Ver historial de versiones publicadas» abre `/admin/politicas/<id>`. Texto plano, versiones publicadas inmutables y referencia histórica por pedido. |
| Primera selección, identidad, SKU, presentación, precio vigente, costo privado y disponibilidad/stock | `/admin/importados`                                          | Aprobación individual o CSV compatible con Excel, con vista previa y confirmación expresa. Los precios de campaña no rellenan los importes de venta. Ver el procedimiento inferior.                                                                                                                                    |
| Cambios posteriores y mínimos de alerta                                                               | `/admin` → producto; `/admin/inventario`                     | El producto permite sus datos y variantes. Los movimientos y ajustes se realizan en Inventario con motivo obligatorio. Reservas y salidas físicas permanecen separadas.                                                                                                                                                |
| Autorizar la apertura de solicitudes                                                                  | `/admin/configuracion` → «Habilitar registro de solicitudes» | El servidor exige al menos un pago y una entrega activos y las cinco políticas publicadas. **Dejar desmarcado durante la preparación**. Esa validación técnica no sustituye la aprobación de textos, tarifas, productos, correo ni del lanzamiento.                                                                    |

Los métodos desactivados se omiten de nuevas solicitudes. Los pedidos anteriores
conservan copias históricas de sus condiciones. Los datos de prueba o textos
provisionales no deben tratarse como información comercial aprobada.

### Correo: intervención técnica pendiente

El adaptador existente admite Resend. Su autorización comercial, costos,
dominio/remitente verificados y una prueba real de recepción están pendientes.
No hay un formulario para introducir claves del proveedor en el navegador.

- El propietario debe confirmar el remitente público autorizado y, privadamente,
  que la cuenta administrativa existente tiene la dirección correcta. Los avisos
  y la recuperación se dirigen a esa identidad; `contactEmail` no los redirige.
  No hay selector independiente de destinatario en Configuración. Cambiar la
  identidad administrativa requeriría una intervención autorizada separada.
- Desarrollo: un técnico configura `.env.zuma-mail.local`, ignorado por Git y con
  ACL restringidas, con `ZUMA_MAIL_PROVIDER`, `ZUMA_MAIL_FROM` y `ZUMA_MAIL_API_KEY`.
  La clave se introduce por un canal privado, nunca por chat o argumentos.
  `npm run dev:shop -- --mail` activa su carga explícita después de autorizarlo;
  no se ejecutó ni se reinició la instancia 3001 en esta auditoría.
- Producción: las mismas variables y `ZUMA_MAIL_ENABLED=true` se configuran como
  variables privadas del servidor autorizado. No copiar el archivo de desarrollo.
- La cola y los reintentos controlados ya existen; el detalle del pedido en
  `/admin/pedidos/<id>` muestra el estado y permite reintentar. Un fallo de aviso
  no revierte el pedido. «Aceptado» por el proveedor no acredita recepción final.
- La recuperación administrativa depende del proveedor y se mantiene cerrada
  si no hay configuración válida. No se enviaron avisos ni enlaces reales aquí.

Se corrigió un aviso estático de `/admin/configuracion` que siempre declaraba el
correo pendiente, incluso con proveedor configurado. Ahora distingue configuración
pendiente, inválida, parcial y disponible usando capacidades del servidor; nunca
afirma recepción comprobada. La prueba de regresión usa solo indicadores sintéticos
y no modifica el envío, autenticación o permisos.

### Primera selección sin activar el catálogo completo

1. Abrir `/admin/importados?photo=verified&state=pending` y filtrar marca, categoría
   o código. Los artículos con incidencias bloqueantes no deben aprobarse.
2. En fichas individuales, seleccionar solo los artículos elegidos; completar
   precio, costo, modalidad y stock comprobados; confirmar identidad y foto.
   «Publicar» y activar marca/categoría requieren decisiones expresas.
3. Para trabajo masivo, «Descargar plantilla del filtro» devuelve hasta 250 filas.
   Importar columnas como texto en Excel para conservar ceros, completar solamente
   las elegidas y guardar CSV UTF-8. `.xlsx` no está soportado.
4. `Aprobar=SI` selecciona una fila. `Aprobar=NO` o vacío la omite sin completar
   importes. `Publicar=NO` convierte en producto operativo todavía en borrador;
   `Publicar=SI` exige precio y disponibilidad válidos. Sin fotografía auténtica utiliza
   un marcador provisional identificado; una foto presente requiere aprobación. Para stock exige al
   menos una unidad; el encargo no inventa existencias físicas.
5. «Validar lote sin guardar» no escribe; «Confirmar las … aprobaciones» guarda
   solo las filas seleccionadas, en grupos de 25 y con resultado por artículo.
   No reintentar a ciegas un resultado incierto: consultar primero el listado.

Activar una marca o categoría cambia esa taxonomía compartida, pero no publica
los demás borradores. El servidor actualiza únicamente el producto identificado
por cada fila aprobada. La regresión de selección comprueba que las filas NO/vacías
no se aprueban ni se rellenan, aunque la fila elegida solicite publicación.

Seleccionar un pago manual no significa que se haya recibido dinero. Las solicitudes
pendientes no reservan unidades; confirmar reserva y despachar registra la salida.
La política comercial de atención debe expresar esa condición al comprador.

### Bloqueos y preparación de producción

No se identificó un defecto nuevo que impida el flujo comercial ya probado. La
corrección del indicador de correo evita un diagnóstico operativo engañoso.
Persisten bloqueos de configuración y aceptación: datos del propietario, correo
real con recuperación y recepción verificados, alojamiento del QR si se elige ese
método, destino productivo autorizado, respaldo y prueba de restauración.

Antes de un lanzamiento autorizado:

1. Revisar una primera selección y conservar el resto en borrador. Autorizar un
   lote comercial explícito; no copiar automáticamente los 1.077 importados.
2. Autorizar el destino de producción independiente. El código rechaza la base
   original protegida y `zuma-development` como destino productivo. Preparar el
   esquema y los permisos mediante un procedimiento revisado específico; no
   reutilizar a ciegas los ejecutores de migración limitados a desarrollo.
3. Configurar privadamente `ZUMA_PRODUCTION_PROJECT_REF`,
   `ZUMA_PRODUCTION_RUNTIME_URL` de `zuma_app`, `ZUMA_PRODUCTION_DATABASE_CA`,
   `ZUMA_PRODUCTION_ORIGIN`, `ZUMA_PRODUCTION_AUTH_SECRET` y
   `ZUMA_PRODUCTION_STORAGE_SECRET_KEY`. Separar usuario administrativo, claves,
   cuenta administrativa y sesiones de los de desarrollo. No dejar imágenes
   productivas dependiendo del bucket de desarrollo sin una decisión explícita.
4. Mantener las activaciones `ZUMA_ENVIRONMENT=production`, `ZUMA_ADMIN_ENABLED`,
   `ZUMA_SHOP_ENABLED` y correo sujetas a la configuración y autorización del
   entorno previsto. Comprobar origen HTTPS, TLS, cookies, Storage y conexiones.
5. Confirmar plan de alojamiento apto, cuotas y costos, respaldos diarios y
   retención de 30 días; incluir Storage y ensayar restauración aislada. No se
   verificaron ni contrataron esas prestaciones en esta tarea.
6. Solo con autorización posterior, probar en el alojamiento previsto, comprobar
   correo y QR reales, revisar aceptación y abrir solicitudes. No publicar ni
   hacer push antes de esa autorización; considerar despliegues automáticos.

La auditoría no ejecutó escrituras remotas, envíos de correo ni cobros. No se
repitió la batería integral de `fc2b8dc`; sus resultados permanecen como antecedente
verificado. Las pruebas locales de regresión, calidad y compilación se realizan
sin credenciales, con PostgreSQL bloqueado, antes del commit de esta corrección.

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

## Preparación por SKU de productos existentes (1 de diciembre de 2026)

En `/admin/importados`, abrir **Preparar precios, costos y existencias por SKU**.
La preparación se amplía con confirmación duradera y aplicación atómica mediante
la extensión `0010_catalog_commercial_updates.sql`. Mientras esa migración siga
pendiente de autorización y aplicación, **solo se descargan propuestas sin escrituras**.
No sustituye el importador inicial ni altera sus decisiones inmutables. El procedimiento
vigente está en [Actualizaciones comerciales](actualizaciones-comerciales.md).

1. Filtrar marca, categoría y búsqueda. Descargar cada lote de hasta 250 variantes.
   La plantilla contiene SKU, UUID de variante, revisión de los valores actuales,
   precio y costo privados, stock físico y reservado. Tratar el archivo como privado.
2. Importar CSV UTF-8 separado por punto y coma en Excel, con SKU como texto.
   No editar las columnas de identidad/revisión. No se instala un lector `.xlsx`.
3. Marcar `SI` exclusivamente en las filas elegidas; completar nuevos importes en Bs
   (hasta dos decimales, sin miles ni fórmulas), stock físico entero cuando corresponda,
   intención `PRUEBA` o `COMERCIAL` y motivo. **Vacío conserva; cero es explícito**.
   Un precio de venta cero es inválido; costo y stock cero son valores permitidos.
   El stock físico nunca puede ser inferior al reservado. No confundir stock con disponible.
4. Subir el CSV y revisar diferencias. SKU, variante y revisión deben coincidir;
   no se normalizan códigos ni se adivinan identidades. Filas duplicadas, fórmulas,
   importes inválidos y datos desactualizados impiden confirmar la propuesta completa.
5. Confirmar y descargar el JSON de propuesta. El servidor vuelve a leer los valores
   y comprueba una huella vinculada al administrador. `applied:false` significa que
   **no se ha escrito nada**. La descarga no constituye registro duradero de aprobación
   ni autorización para ejecutar ese JSON como instrucciones SQL. No guarda la hoja
   en el navegador, el repositorio o un informe del servidor.

La condición `PROVISIONAL_DE_PRUEBA` se conserva aunque la intención sea COMERCIAL.
`APROBACION_COMERCIAL_REGISTRADA` indica una aprobación inicial, no certifica que
los valores sigan vigentes. `PENDIENTE_CONFIRMACION_COMERCIAL` tampoco autoriza ventas.
No se copian precios históricos de revista, costos calculados ni stock simulado a las
columnas nuevas. No se modificaron productos, fotos, aprobaciones, existencias o pedidos.

### Pendiente para aplicar y convertir valores en definitivos

Los 1.050 productos de prueba ya fueron convertidos y no pueden reutilizar la aprobación
inicial para actualizarse. La aplicación masiva está implementada con revisión por variante,
bloqueo breve de inventario, historial duradero, motivo, administrador, idempotencia y
transición explícita a definitivo. Su activación requiere autorizar y aplicar 0010 y
verificarla en PostgreSQL de desarrollo. No se elimina `ZUMA-TEST-` ni se reescribe una
aprobación anterior. La confirmación por variante no autoriza copiar automáticamente esos
SKU a producción ni publicar la tienda. No se aplicaron valores comerciales reales.

El propietario debe proporcionar una primera selección por SKU, precios vigentes aprobados,
costos reales, existencias físicas comprobadas y modalidad stock/encargo. También debe
confirmar identidad y presentación. La fotografía auténtica conserva prioridad visual,
pero no es obligatoria: el marcador provisional no acredita identidad ni representa el artículo.
Los productos no elegidos seguirán pendientes. Ninguna propuesta habilita checkout real.

### Dónde completar la configuración restante

- `/admin/configuracion`: WhatsApp con país, nombre/contacto del negocio, métodos de pago
  manuales, instrucciones, URL HTTPS del QR y entregas/recojo con tarifa aprobada.
  No existe subida específica de QR: requiere un alojamiento autorizado y accesible.
- `/admin/politicas`: revisar y publicar las cinco políticas y sus versiones. No presentar
  textos provisionales como asesoramiento legal aprobado.
- Configuración privada del servidor: proveedor/remitente de correo y clave, identidad
  destinataria administrativa y comprobación de recepción/recuperación. El correo de
  contacto del formulario no configura esos servicios.
- En la instancia `--demo`, la edición de configuración comercial está bloqueada. Prepararla
  en una instancia administrativa autorizada sin `--demo`, conservando desmarcado
  «Habilitar registro de solicitudes». No cambiar automáticamente la instancia 3001.

### Decisiones de infraestructura antes de publicar

Vercel Hobby es de uso personal no comercial: confirmar un plan apto y aprobar sus costos.
No se verificó la facturación de esta cuenta ni se contrató un plan.
Fuente: [Hobby](https://vercel.com/docs/plans/hobby).

Supabase Free admite dos proyectos activos gratuitos por usuario en las organizaciones
de las que es propietario o administrador. Si el original y desarrollo consumen ambos,
un tercer proyecto productivo separado no debe asumirse gratuito. Comprobar cuota real
y aprobar el presupuesto/destino; no eliminar ni pausar proyectos automáticamente.
Fuente: [preguntas de facturación](https://supabase.com/docs/guides/platform/billing-faq).

La secuencia pendiente es: autorizar proyecto productivo independiente y plan; preparar
migraciones y permisos específicos con respaldo; configurar TLS, runtime `zuma_app`, Storage
y autenticación con secretos nuevos; importar únicamente selección y valores definitivos;
configurar negocio/correo/políticas; autorizar Preview separado; verificar aceptación,
restauración y sesiones HTTPS; autorizar expresamente Production y apertura de pedidos.
Se conserva `zumas.vercel.app` hasta esa autorización. No se ejecutó ninguna de esas
operaciones sobre producción durante esta preparación.
