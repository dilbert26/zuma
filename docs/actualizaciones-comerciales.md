# Actualización comercial por SKU

Ruta existente: `/admin/importados` → «Revisar, confirmar y aplicar…».
Solo desarrollo, referencia `emdbwbiybqbotwdtlula`, runtime `zuma_app` con TLS verificado.
No cambia fotos, SKU, taxonomías, estado publicado, pedidos, métodos de pago ni checkout.

## Uso por el propietario

1. Filtrar marca, categoría y búsqueda; descargar CSV privado en lotes de hasta 250 variantes.
   Importar en Excel como CSV UTF-8 separado por punto y coma, conservando SKU como texto.
   El formato anterior de 16 columnas permanece compatible; no se admite `.xlsx` binario.
2. Marcar `SI` solo en las filas elegidas, completar valores nuevos y motivo.
   `PRUEBA` permite dejar valores en blanco para conservarlos; cero es explícito.
   `COMERCIAL` exige precio y costo reales explícitos y stock físico real explícito para
   variantes de stock, aunque coincidan con el valor actual. No hereda revista, 50% ni 10–15.
   Para encargo dejar stock nuevo vacío. No se cambia la modalidad desde esta hoja.
3. «Revisar diferencias sin aplicar» relee SKU, UUID, revisión, valores y evidencias.
   Resolver todas las incidencias; ninguna fila defectuosa se aplica por separado.
   Para COMERCIAL, confirmar expresamente valores e identidad/presentación. Confirmar las
   fotografías auténticas cuando existan; su ausencia no bloquea la aprobación comercial.
4. «Confirmar lote y descargar respaldo» guarda una confirmación inmutable y sus valores
   anteriores. **Todavía no modifica precios, costos o stock**. Guardar el JSON en lugar privado:
   contiene costos internos. La base conserva también el respaldo si falla la descarga.
5. Revisar el lote y marcar la confirmación de aplicación. «Aplicar lote completo» modifica
   exclusivamente las variantes seleccionadas dentro de una transacción. Cualquier error
   revierte todas las filas. El comprobante debe indicar `applied:true`.
6. «Recuperar lotes recientes e historial» permite consultar y recuperar las últimas veinte
   confirmaciones del mismo administrador. «Consultar estado actual» resuelve cortes de red.
   No se reintenta automáticamente un COMMIT incierto. Un reintento manual exacto del mismo
   lote consulta/reutiliza el resultado previo, sin duplicar movimientos ni sumar stock.

Las propuestas JSON antiguas `purpose:proposal_only` no son autorizaciones persistentes.
Volver a revisar su CSV y confirmar mediante el flujo nuevo. No se ejecutan instrucciones
de un JSON descargado ni se permite cargar snapshots de respaldo como cambios directos.

## Qué significa definitivo

La confirmación COMERCIAL exige evidencia documental sin conflictos, correspondencia de
nombre/presentación, marca y categoría activas, variante activa y valores reales explícitos.
La fotografía auténtica no es obligatoria. La evidencia de identidad se conserva aunque
`photoId` y `photoSha256` sean nulos; una imagen no sustituye la aprobación comercial.
Sin fotografía se admite ausencia de URL o el marcador provisional autorizado. Los productos
publicados del catálogo provisional ya conservan ese marcador. Esta actualización no cambia
su URL ni publica automáticamente borradores. Al aprobar inicialmente un artículo sin URL y
solicitar su publicación expresa, se asigna el marcador con texto «IMAGEN PROVISIONAL»;
una fotografía existente nunca se sobrescribe. No admite una URL ajena o una imagen no verificada
como si fuera propia. Si hay foto real, debe corresponder a los registros de asociación existentes.
La prioridad de fotos auténticas de la portada y el orden por calidad no cambian.

No se convierten reservas simuladas en compromisos reales: las variantes provisionales
con reservas deben conciliarlas antes de aprobar stock comercial. El stock físico debe
cubrir las reservas; disponible sigue siendo físico menos reservado. Cero stock real
aprobado es válido, pero no permite comprar bajo modalidad stock.

El estado definitivo se deriva del último historial por variante y su evidencia vigente.
Si cambian precio, costo, SKU, modalidad o identidad, requiere otra revisión.
Una fotografía auténtica nueva o la ausencia de fotografía no revocan una aprobación financiera;
la asociación fotográfica vigente se comprueba de forma independiente. Una imagen ajena bloquea
el estado verificable hasta corregirla o usar el marcador provisional.
Los movimientos normales posteriores de inventario no borran la aprobación financiera.
Un producto figura definitivo únicamente cuando todas sus variantes cumplen las condiciones.
Una variante definitiva no acepta propuestas PRUEBA. No se renombran SKU ni se borra la
evidencia provisional original: un identificador histórico `ZUMA-TEST-` sigue excluido de
producción por los controles existentes. Preparar su identidad productiva será una operación
expresa del lanzamiento, no una copia automática de desarrollo.

## Persistencia, permisos y recuperación

`0010_catalog_commercial_updates.sql` añade únicamente:

- `catalog_update_batches`: confirmación, administrador, huellas, fecha y filas canónicas con
  sus snapshots anteriores y evidencias. Sin binarios, credenciales, cookies ni archivos CSV.
- `catalog_variant_updates`: operación única, lote, variante, versión por variante, motivo,
  valores anteriores/nuevos y evidencia. Es el historial y recibo de aplicación.

`zuma_app` recibe SELECT y únicamente INSERT en las columnas explícitas de esas dos tablas.
No recibe UPDATE/DELETE de evidencia, secuencias, DDL ni privilegios adicionales generales.
Las actualizaciones de variantes, balances, movimientos y auditoría usan permisos existentes.
Las migraciones 0001–0009 y el marcador operativo 7 permanecen intactos; 0010 usa su propio
marcador de extensión. Sin extensión verificada, confirmar/aplicar queda bloqueado.

Se verifican destino, contrato y TLS antes y después de la escritura. La autorización se
revalida dentro de la transacción. Una exclusión por lote y bloqueos ordenados de producto,
variante, inventario y taxonomías impiden aplicaciones simultáneas incoherentes. Después de
bloquear se repite la comparación con la revisión y evidencia confirmadas. Las escrituras
usan consultas parametrizadas por conjuntos; no hay llamadas a Storage o correo ni esperas
de interacción humana mientras se mantienen bloqueos.
Se conserva el límite por sentencia y bloqueo existente y se acota cada transacción nueva
a 20 segundos con `SET LOCAL transaction_timeout` de PostgreSQL 17, sin configuración global.

Una corrección posterior se prepara como otro CSV con revisión vigente y motivo. El respaldo
no se aplica a ciegas: no debe sobrescribir ventas, reservas o ajustes posteriores. La versión
anterior del código es compatible si se conservan las tablas y el contrato operativo; no
borrar la extensión ni su historial para revertir código. Respaldo de base y restauración
ensayada siguen siendo requisitos separados del lanzamiento.

## Activación de desarrollo — 2 de diciembre de 2026

0010 se aplicó mediante una única transacción, con COMMIT confirmado y lectura independiente.
Se crearon las dos tablas vacías, con tres claves foráneas, dieciséis CHECK y seis índices.
Se verificaron 272 permisos efectivos por columna, las restricciones y los datos anteriores.
El contrato operativo permanece en 7 y la extensión tiene marcador propio `catalog-updates:v1`.
No se cargaron precios, costos ni existencias reales.
SHA-256 de `0010_catalog_commercial_updates.sql`:
`6ebf269b7a786e3f038b05489e0211158841ae588901ef262202084453e01674`.
La identidad, TLS 1.3 en ambos tramos y las huellas 0001–0009 se verificaron antes de escribir.
Se conservó una copia lógica cifrada con DPAPI en `.secrets/backups/`, con ACL restringidas
al usuario de Windows y SYSTEM; se comprobó el descifrado exacto sin mostrar sus datos.
Incluye filas y metadatos del esquema y las migraciones revisadas. No contiene archivos de
entorno ni claves de conexión. DPAPI depende del perfil de Windows: no sustituye respaldos
productivos independientes ni una prueba completa de restauración.

La aceptación `tests/integration/catalog-commercial-update.test.mjs` usa un esquema temporal,
un administrador sintético y productos ficticios; nunca la cuenta ni sesión del propietario.
Requiere `ZUMA_RUN_COMMERCE_INTEGRATION` y `ZUMA_RUN_CATALOG_UPDATES_INTEGRATION` con valor
`emdbwbiybqbotwdtlula`. Ejecutar `npm run test:catalog-updates:integration` únicamente con
autorización vigente para esas escrituras sintéticas. Verifica confirmación, aplicación,
historial, reintentos, revisión obsoleta, concurrencia, permisos y limpieza del namespace.
Las pruebas no se ejecutan durante instalación, compilación ni arranque de la aplicación.

Resultado de aceptación del 2 de diciembre: seis pruebas reales superadas, ninguna fallida
u omitida. Se comprobó también la publicación expresa y lectura pública de artículos
sintéticos con marcador provisional y la ausencia de costos en el DTO público.
La lectura final independiente confirmó las 1.077 referencias, los 1.050 productos provisionales,
ambas tablas nuevas vacías y cero namespaces sintéticos. Se compararon todos los datos y
metadatos anteriores con el respaldo descifrado en memoria, sin imprimirlos.
La aceptación detectó y corrigió una referencia a `updated_at` inexistente en variantes;
la consulta usa ahora únicamente las columnas aprobadas, sin alterar migraciones ni permisos.

No se suministró un CSV comercial aprobado: los 1.050 productos operativos provisionales
continúan sin convertirse en definitivos. El modo demostración y las ventas reales no cambian.

Referencia técnica: [bloqueos en PostgreSQL 17](https://www.postgresql.org/docs/17/explicit-locking.html).
