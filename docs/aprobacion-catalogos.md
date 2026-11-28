# Revisión y aprobación comercial de catálogos

## Qué se conserva

La importación documental y la asociación actual de fotografías están cerradas. Este módulo no repite OCR, recortes, importaciones ni subidas. Conserva los 1.077 productos y su evidencia, las fotografías, códigos con ceros iniciales, atributos, páginas y precios históricos. Las fichas de Ésika, Cyzone y L’Bel siguen como borradores hasta una decisión comercial expresa.

La pantalla **Revisar importados**, en `/admin/importados`, permite filtrar por marca, categoría, nombre/código, fotografía y estado de revisión. Prioriza las 201 fichas con imagen asociada. Muestra contenido neto y su unidad, unidad de venta, presentación, tono, piezas, dimensiones y componentes sin sumar contenidos de un set. Los importes históricos de campaña 18/2026 están separados de los campos de venta y costo de Zuma.

## Decisiones del propietario

Para cada artículo seleccionado se necesitan:

- Identidad, código, unidad de venta, contenido, presentación/tono y composición confirmados.
- SKU y etiqueta de variante aprobados. El SKU sugerido combina marca, código y una parte del identificador de ficha; no es un nuevo código del fabricante.
- Precio de venta actual en Bs y costo privado de adquisición. Deben introducirse expresamente, incluso cuando el costo sea cero.
- Modalidad `stock` o `on_request`, y existencias iniciales expresas. Por encargo requiere stock inicial cero: no se inventa una existencia física.
- Revisión comercial de la fotografía. Una asociación documental correcta no certifica calidad suficiente ni elimina textos o precios de campaña impresos en la imagen. Las 69 imágenes con lado menor de 200 píxeles se señalan para revisión.
- Conservar borrador o publicar. Publicar requiere foto principal aprobada, precio positivo, variante activa y disponibilidad: stock positivo o encargo confirmado.
- Si corresponde, autorización expresa para activar marca/categoría. Esto puede cambiar la visibilidad de otros productos publicados que las utilicen; no es una activación implícita.

Un set/kit se convierte en una variante del conjunto completo. El stock aprobado cuenta conjuntos, no unidades de sus componentes. No se descuentan automáticamente componentes compartidos. Los tonos y tamaños importados siguen como productos separados; no se fusionan automáticamente familias con nombres similares.

## Aprobación individual y por lotes

1. Filtrar y abrir los atributos de las fichas. Revisar la foto y las incidencias.
2. Seleccionar hasta 25 artículos por operación HTTP, introducir las decisiones y pulsar **Revisar artículos seleccionados**.
3. Revisar la vista previa de precio, costo, stock y publicación. Esta acción solo lee PostgreSQL.
4. Confirmar explícitamente. Cada artículo usa su propia transacción breve, con comprobación de sesión vigente, destino y revisión. No hay llamadas a Storage durante la transacción.
5. Consultar el resultado de cada artículo y recargar el listado. Las filas rechazadas no se convierten. Un error no controlado o resultado incierto detiene el resto del lote.

La conversión reutiliza el producto existente y crea exactamente una variante, un saldo inicial y el historial de inventario correspondiente, una aprobación inmutable y auditoría administrativa. No actualiza la evidencia ni sus precios históricos y no elimina fotografías. El formulario convencional bloquea la creación de variantes de una ficha importada que todavía no tenga aprobación.

### Excel: formato disponible y límites

Está implementada la ida y vuelta **CSV UTF-8 compatible con Excel**, separada por punto y coma. No es un archivo `.xlsx` ni se renombra como tal. El soporte nativo `.xlsx` queda pendiente de autorizar la dependencia propuesta; no se instaló una biblioteca sin aprobación.

La descarga incluye hasta los primeros 250 artículos del filtro, con identificadores/revisión/operación, código, atributos e historia. Acotar por marca o categoría para otros lotes. La plantilla de la primera selección contiene los 201 artículos con fotografía. Los precios, costos, disponibilidad, stock y aprobaciones se dejan vacíos, nunca se rellenan desde precios de revista.

En Excel, usar **Datos → Desde texto/CSV**, UTF-8, separador `;`, e importar las columnas como **texto** para conservar los ceros de códigos e identificadores. Completar:

| Columna                                            | Entrada                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| Aprobar                                            | `SI` para seleccionar; vacío o `NO` omite la fila                |
| Precio_venta_Bs / Costo_privado_Bs                 | Decimal explícito, hasta dos decimales; sin separadores de miles |
| Disponibilidad                                     | `stock` / `on_request`                                           |
| Stock_inicial                                      | Entero explícito entre 0 y 1.000.000                             |
| Identidad_confirmada                               | `SI`, solo tras revisar la identidad                             |
| Foto_aprobada / Activar_marca_categoria / Publicar | `SI` / `NO` explícitos                                           |

Conservar cabeceras, identificadores, códigos, revisión y operación. Guardar nuevamente como CSV UTF-8 separado por punto y coma. No usar fórmulas: no se ejecutan ni se aceptan como importes. La exportación neutraliza texto que pudiera interpretarse como fórmula. Máximo 2 MB y 250 filas; primero se validan todas las filas seleccionadas y se muestra la vista previa, sin escribir. La confirmación procesa grupos de hasta 25, se detiene ante un resultado fallido y presenta la cantidad confirmada. No hay reintentos automáticos.

La plantilla puede contener costos privados después de completarla: conservarla en almacenamiento local privado, no incorporarla a Git ni compartirla como catálogo público.

## Idempotencia y recuperación

Cada fila conserva un UUID de operación y una revisión SHA-256 vinculada a su ficha, producto, evidencia, identidad, galería principal y variantes/saldos actuales. La solicitud normalizada tiene otra huella que incluye precios, costo, stock y confirmaciones. No es un token de autorización: también se requiere una sesión administrativa válida y reciente, CSRF de origen exacto y autorización dentro de cada transacción.

Se bloquean el producto y la operación durante la escritura. La adquisición de los bloqueos asesores de operación y ficha es **no bloqueante**: si otra solicitud ya los tiene, se devuelve `busy`, se revierte sin escribir y no se reintenta automáticamente. Después de consultar el estado, repetir la misma operación permite recuperar el resultado confirmado. La clave primaria de ficha impide dos conversiones del mismo producto; operación y variante también son únicas. Un reintento con el mismo administrador, operación y solicitud devuelve el resultado previo sin volver a ingresar stock. Otros datos u otro administrador no reutilizan esa aprobación. Las actualizaciones posteriores de un producto ya convertido usan los módulos existentes de catálogo/inventario; esta pantalla no vuelve a establecer su stock ni pisa una conversión previa.

Ante respuesta perdida o COMMIT incierto, consultar el listado antes de reintentar. Conservar los identificadores de la plantilla: no generar otra operación para forzar la aprobación. La vista previa también reconoce un reintento exacto ya confirmado. Ante cambio de datos, revisar la ficha actual; no sustituir a mano la revisión para saltar un conflicto.

## Incidencias pendientes

- L’Bel `20352`: la página indica `00352`; necesita una corrección documental trazable.
- Ésika `10889`: el código observado es `10869`; no aprobar la identidad equivocada.
- L’Bel `07753`: discrepancia `15 g` / `15 ml`; no elegir una unidad por suposición.

Estas fichas están bloqueadas. No existe un botón para ignorar la incidencia o reescribir la evidencia original. Las 876 fichas sin foto siguen consultables y pueden prepararse como borrador, pero no publicarse sin una imagen adecuada aprobada.

## Activación SQL en desarrollo

SHA-256 revisable de 0009: `9c63107a2d23c5bf729f0273ea26d69cacb00686be4a033e85a1b21d101e47f6`.

`src/db/migrations/0009_catalog_commercial_approvals.sql` es una extensión aditiva; no modifica 0001–0008 ni cambia el contrato operativo 7. **Aplicada el 28/11/2026 exclusivamente en `zuma-development`**, con autorización expresa, COMMIT confirmado y comprobación independiente. El esquema conserva el contrato principal 7 y añade la extensión `commercial-approvals-v1`. Si la extensión falta o no coincide, el guardado sigue bloqueado/fail-closed.

Crea únicamente `zuma.catalog_commercial_approvals`: ficha como clave primaria/FK, operación única, huellas, administrador, variante única/FK, SHA de la fotografía aprobada, decisión JSON limitada y fecha. Las FK impiden borrar referencias. La decisión debe conservar identidad confirmada, ficha, operación y revisión coherentes con sus columnas. Se revocan permisos de PUBLIC y roles de API; `zuma_app` solo recibe `SELECT` e `INSERT` de las ocho columnas necesarias. No recibe UPDATE, DELETE, permisos generales ni DDL. Las demás escrituras usan los permisos ya existentes sobre catálogo, inventario y auditoría.

Procedimiento utilizado y requisitos para cualquier nueva instalación autorizada:

1. Revisar la huella definitiva de 0009 y el commit local; verificar identidad `emdbwbiybqbotwdtlula`, TLS en ambos tramos, contrato 7 y huellas previas.
2. Verificar la extensión documental 0008 y ausencia de conflictos de tabla/operaciones activas. Tomar huellas y cantidades de catálogo/fotografías, sin exportar datos personales.
3. Aplicar solo 0009 mediante conexión de migraciones, con autorización expresa, transacción, bloqueo asesor y tiempos limitados; verificar estructura, claves, índices, privilegios efectivos y ausencia de cambios ajenos antes de COMMIT.
4. Comprobar desde otra conexión de lectura el comentario de versión, permisos y conservación de datos. La aplicación usa exclusivamente `zuma_app`.
5. Ejecutar una aceptación remota sintética aislada, incluyendo reintento y concurrencia, antes de aprobar artículos comerciales. Las pruebas actuales de escrituras son simuladas y no certifican el motor PostgreSQL remoto.

Si hay error anterior a COMMIT, ROLLBACK. Si el COMMIT es incierto, no repetir: inspeccionar mediante lectura independiente. No revertir borrando la tabla si ya contiene aprobaciones; deshabilitar el acceso al flujo y conservar evidencia/variantes/movimientos para revisar. Las migraciones anteriores permanecen intactas.

## Vista previa sin modificar el servidor activo

`node --conditions=react-server scripts/catalog/preview-approvals.mjs` abre una conexión runtime verificada y transacción **READ ONLY**, lee las fichas existentes y genera en `output/catalog-import/c18-2026/commercial-review/`:

- `vista-previa.html`: filtros, imágenes, atributos, incidencias y selección local. No escribe ni aprueba en Supabase.
- `primera-seleccion.csv`: plantilla vacía para los artículos fotografiados.
- `revision.json` y `resultado.json`: inventario y cantidades del diagnóstico, sin credenciales.

La pantalla integrada está en `/admin/importados` cuando se ejecute este commit en una instancia autorizada. La actualización de la copia aislada 3001 sigue el procedimiento reversible de abajo. La vista HTML es una captura de revisión anterior, no una sesión administrativa ni una confirmación comercial; no debe sustituir el estado actual del panel.

## Verificación local

`tests/unit/catalog-approval.test.mjs` cubre identidad y unidades, separación de precios, filtros, incidencias, validación, autenticación reciente/revocación, CSRF, transacción/rollback, reintentos, aislamiento administrativo, concurrencia simulada y CSV. Se incorpora a `npm run test:unit`. La compilación y controles se ejecutan sobre una copia del índice preparado sin credenciales, con conexiones PostgreSQL deshabilitadas. Betterleaks analiza el índice completo antes del commit.

No se certificó importación `.xlsx` ni aprobación de artículos comerciales reales. No se activaron ventas, se cambiaron precios, se asignaron existencias ni se publicó ningún artículo comercial automáticamente.

Comprobación de desarrollo del 28/11/2026: Ésika 497 fichas / 80 fotografías / 1 incidencia; Cyzone 351 / 71 / 0; L’Bel 229 / 50 / 2. Cero aprobaciones comerciales todavía. Las cantidades y huellas de productos, variantes, fotografías, marcas, categorías y evidencia se conservaron durante la consulta READ ONLY. La suite local obtuvo 626 pruebas unitarias correctas (31 nuevas) y 6 de Preview; controles y compilación correctos en una copia del índice sin credenciales. ESLint excluye únicamente los informes generados de `output/catalog-import/`, ya ignorados por Git y Prettier; sigue comprobando sus generadores versionados.

## Aceptación real de la activación

`scripts/catalog/activate-approvals.mjs` verifica la huella de las nueve migraciones, identidad, TLS 1.3 en ambos tramos, propietario, privilegios runtime y la extensión documental. Sin `--apply` hace únicamente la comprobación previa de una instalación todavía ausente. Con `--apply`, y solo con autorización del propietario, usa la conexión de mantenimiento, bloqueo asesor y transacción con tiempos limitados. No repetirlo si la tabla ya existe ni ante COMMIT incierto.

Antes del COMMIT se comprobaron 9 columnas, 3 FK con ON DELETE RESTRICT, 4 CHECK, 3 índices únicos válidos, ausencia de acceso público y 144 combinaciones de privilegios por columna/rol. Se compararon huellas de datos, estructura, índices y ACL de las 35 tablas anteriores. Una conexión independiente confirmó las 36 tablas finales y la conservación de Storage. El estado anterior y el resultado están en `output/catalog-import/c18-2026/commercial-review/activation-0009.json`; contiene cantidades y huellas, nunca credenciales ni filas originales.

La aceptación remota se ejecuta mediante `npm run test:catalog-approvals:integration`, con **ambas** variables temporales `ZUMA_RUN_COMMERCE_INTEGRATION` y `ZUMA_RUN_CATALOG_APPROVAL_INTEGRATION` fijadas expresamente a `emdbwbiybqbotwdtlula`. Sin ellas, el ensayo se marca como no ejecutado y no lee credenciales ni conecta. No pertenece a los comandos de instalación, compilación ni suite unitaria.

Resultado real final: **19 pruebas correctas, cero fallidas**. Usaron un esquema efímero `zuma_acceptance_…`, un administrador sintético, Better Auth 1.7.28 y `zuma_app` para las operaciones runtime. No se usaron las credenciales ni la sesión del propietario. Se verificaron filtros, CSV sin importes implícitos, confirmación de borrador, idempotencia, dos transacciones concurrentes, rollback provocado por fallo de auditoría, permisos negativos y revocación real de sesión. Una instancia Next temporal en loopback probó la página autenticada y su navegación, las API, registro público bloqueado, CSRF, errores, CSV y repetición de la aprobación. Los importes y existencias de ensayo solo existieron en el esquema sintético; no se asignaron a las fichas comerciales.

La ampliación detectó una contención que antes podía devolver `uncertain` al esperar más que `lock_timeout`. Se corrigió mediante adquisición no bloqueante y resultado controlado `busy`, manteniendo idempotencia y sin ampliar tiempos ni ejecutar reintentos automáticos. El ensayo también se adaptó a la redirección por streaming documentada de Next (puede emitir HTTP 200 con `NEXT_REDIRECT`, sin datos privados) y a la ruta temporal canónica de Windows para limpiar con seguridad. Las pruebas finales verificaron esas correcciones; no se aceptaron resultados ambiguos como aprobaciones.

El servidor HTTP de ensayo, su archivo runtime protegido por ACL, las sesiones, cuentas, variantes, movimientos y el esquema sintético se eliminaron. No se escribieron objetos en Storage. Una lectura independiente confirmó los **1.077 borradores originales, cero aprobaciones comerciales, 204 objetos de Storage y cero esquemas de ensayo residuales**, con las huellas anteriores conservadas. La verificación final está en `post-acceptance.json` junto al informe de activación.

La selección final superó **627 pruebas unitarias, 6 de Preview, ESLint, TypeScript, Prettier, `check` y compilación**, en una copia exacta del índice sin credenciales y con PostgreSQL bloqueado. También se comprobó que el nuevo comando remoto, sin las dos autorizaciones de entorno, marca el ensayo como no ejecutado y no abre conexiones. Esa omisión intencional no se contabiliza como aceptación remota; las 19 pruebas reales se ejecutaron por separado con autorización.

## Actualización reversible de la instancia local

La copia de 3001 se actualiza únicamente después de verificar el código y el commit local. El procedimiento identifica supervisor, árbol de procesos, listener loopback y manifiesto de origen; comprueba inactividad SQL y ausencia de transferencias/leases pendientes. Una conexión persistente de HMR no se interpreta por sí sola como una escritura administrativa.

Se prepara el código confirmado fuera del árbol activo, se respaldan únicamente los archivos versionados que se reemplazarán y se aparta la caché `.next`. Se conservan en su ubicación los archivos privados runtime/Storage y el certificado, comprobando hashes y ACL antes/después. No se copian `.git`, configuraciones administrativas ni secretos nuevos. Solo se reinicia el árbol identificado del puerto 3001. Ante fallo de arranque o HTTP, se restaura el código, manifiesto y caché anteriores; no se revierte ni se borra la extensión remota.

Tras la actualización se comprueban login, redirección de rutas privadas, API/CSV sin sesión, CSRF y catálogo público sin costos. La comprobación privada de runtime usa solo lectura, `zuma_app`, el proyecto autorizado y TLS; no crea una sesión del propietario. El manifiesto y el resultado de actualización registran el commit efectivo y el respaldo reversible. La aceptación autenticada con la cuenta del propietario queda como prueba manual: entrar en `/admin/importados`, filtrar los 201 artículos fotografiados y aportar únicamente decisiones comerciales aprobadas. No volver a generar ni sobrescribir una plantilla que ya contenga decisiones del propietario.
