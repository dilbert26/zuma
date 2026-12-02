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
   Para COMERCIAL, confirmar expresamente valores, identidad/presentación y fotografías.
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
nombre/presentación, marca y categoría activas, variante activa y fotografía auténtica
aprobada en los registros existentes, con lado menor de al menos 200 píxeles. El marcador
genérico, una URL aislada y una foto pequeña no bastan. Los casos no cubiertos por esa
evidencia permanecen pendientes; esta entrega no amplía el sistema de revisión fotográfica.

No se convierten reservas simuladas en compromisos reales: las variantes provisionales
con reservas deben conciliarlas antes de aprobar stock comercial. El stock físico debe
cubrir las reservas; disponible sigue siendo físico menos reservado. Cero stock real
aprobado es válido, pero no permite comprar bajo modalidad stock.

El estado definitivo se deriva del último historial por variante y su evidencia vigente.
Si cambian precio, costo, SKU, modalidad, identidad o foto aprobada, requiere otra revisión.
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

## Activación pendiente

No se aplicó 0010 ni se cargaron precios, costos o existencias reales en esta entrega.
SHA-256 de `0010_catalog_commercial_updates.sql`:
`6ebf269b7a786e3f038b05489e0211158841ae588901ef262202084453e01674`.
Antes de autorizar su aplicación en desarrollo: revisar la huella del archivo confirmado,
verificar proyecto/TLS, huellas 0001–0009 y permisos; conservar respaldo y comprobar actividad.
Aplicar el SQL en una transacción, verificar tablas, restricciones, índices y permisos por
columna antes de COMMIT y leer el resultado desde otra conexión. No cambiar marcadores a mano.
Después ejecutar la aceptación con datos sintéticos aislados, incluida concurrencia real de
PostgreSQL. Las pruebas actuales simulan persistencia y no certifican esa ejecución remota.

No se suministró un CSV comercial aprobado: los 1.050 productos operativos provisionales
continúan sin convertirse en definitivos. El modo demostración y las ventas reales no cambian.

Referencia técnica: [bloqueos en PostgreSQL 17](https://www.postgresql.org/docs/17/explicit-locking.html).
