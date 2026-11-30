# Catálogo provisional de desarrollo — campaña 18/2026

Esta preparación fue autorizada exclusivamente para `zuma-development`, referencia
`emdbwbiybqbotwdtlula`. **No constituye aprobación comercial ni habilitación para vender.**
No se repiten OCR, revisión de páginas ni importación documental.

## Selección y reglas

Se consulta el inventario documental existente en PostgreSQL, no el precio visible
del producto operativo. Se conserva cada observación original, su página, código,
presentación, tono y componentes de sets.

- Se admite el precio explícito de campaña individual por artículo o el precio
  total explícito de un set con código propio. Los obsequios incluidos en ese set
  se conservan como componentes; no se suman sus contenidos ni precios valorizados.
- Sin ese precio se admite un único precio regular explícito y sin condiciones.
  La decisión conserva el tipo elegido y toda su evidencia documental.
- Se rechazan precios «desde», por cantidad, con condiciones no soportadas, precios
  aplicables contradictorios e incidencias documentales conocidas. Las tres notas
  individuales admitidas expresamente son descriptivas del empaque o de existencias,
  no requisitos de compra adicional; su lista está en `provisional-plan.ts`.
- El precio se utiliza como referencia **histórica y provisional**, no se crea una
  promoción vigente ni se supone vigente la campaña.
- Costo: 50% del precio en centavos, calculado con `BigInt`; al medio centavo se
  redondea hacia arriba. Por ejemplo, 125,01 Bs genera costo 62,51 Bs.
- Stock: `10 + SHA256(marca|código|id_documental)[primeros 32 bits] % 6`.
  Es una entrada de inventario simulada, con motivo y auditoría explícitos.
- Se reutilizan el producto documental y sus atributos. Se crea una variante por
  código comercial documentado; no se fusionan tonos, tamaños ni componentes de kits.

Simulación previa sobre los 1.077 registros existentes:

| Marca  | Total | Elegibles | Bloqueados | Precio ambiguo/condicionado | Conflicto documental | Sin foto original | Genérica necesaria |
| ------ | ----: | --------: | ---------: | --------------------------: | -------------------: | ----------------: | -----------------: |
| Ésika  |   497 |       494 |          3 |                           2 |                    1 |               417 |                415 |
| Cyzone |   351 |       349 |          2 |                           2 |                    0 |               280 |                280 |
| L’Bel  |   229 |       207 |         22 |                          20 |                    2 |               179 |                157 |
| Total  | 1.077 |     1.050 |         27 |                          24 |                    3 |               876 |                852 |

Ninguno carece de toda referencia de precio; los 24 bloqueados por precio carecen
de un precio individual/de set aplicable inequívoco. De las 201 fotos originales,
198 corresponden a elegibles y tres a registros que continúan bloqueados.

## Separación respecto de datos comerciales confirmados

La decisión inmutable en `catalog_commercial_approvals.decision.provisional`
identifica finalidad, proyecto, reglas, evidencia y `commercialApproval:false`.
La interfaz muestra «DATOS PROVISIONALES DE PRUEBA» y no contabiliza estas decisiones
como aprobaciones comerciales. No se modifican migraciones, RLS ni permisos.

Los SKU reservados `ZUMA-TEST-…` permanecen identificables y no pueden perder ese
prefijo al editar una variante. Las consultas públicas, detalle, carrito, cotización
y sitemap rechazan esos productos fuera del modo local estricto de desarrollo,
incluidos Vercel y `NODE_ENV=production`, aunque se copiara accidentalmente una fila.
No se deben trasladar estos registros ni decisiones a producción. Una aprobación
comercial definitiva requiere revisar sus importes y disponibilidad y un procedimiento
explícito posterior; este proceso no los promueve automáticamente.

La imagen genérica compartida dice que no existe fotografía del artículo y que son
datos de prueba. No imita productos, no sustituye fotos originales y no se registra
como fotografía documental verificada. Las 201 filas originales de fotografías se
comprueban mediante huellas antes y después.

## Ejecución privada, respaldo y repetición

Desde el repositorio limpio y confirmado, con la configuración privada existente:

```powershell
node --conditions=react-server scripts/catalog/provisional-development.mjs --plan
node --conditions=react-server scripts/catalog/provisional-development.mjs --apply <SHA-del-plan>
node --conditions=react-server scripts/catalog/provisional-development.mjs --verify
```

`--plan` realiza exclusivamente lecturas remotas. Genera un directorio nuevo
`output/catalog-import/c18-2026/provisional-run-v1`, ignorado por Git y con ACL para
el propietario y SYSTEM. Si ya existe, no lo sobrescribe. Contiene:

- `plan.json`: candidatos, incidencias, precios elegidos y evidencia por artículo.
- `backup.json`: productos originales completos, taxonomías y huellas de tablas,
  fotografías, fuente documental, estructura y Storage. No contiene credenciales,
  correos, contraseñas ni hashes de autenticación; las tablas privadas solo aportan
  cantidades y huellas globales irreversibles.
- `manifest.json`: commit de origen, huellas de código crítico, plan y respaldo.
- `placeholder.webp`: imagen neutra derivada del SVG revisable del repositorio.
- `verification.json`: resultado independiente de la ejecución y cantidades por marca.

Se validan destino y TLS 1.3 en ambos tramos antes de escribir. El respaldo se lee
con conexión de mantenimiento; **los cambios de catálogo usan `zuma_app`**. El ID
del único administrador habilitado se registra para trazabilidad, sin fabricar ni
utilizar su sesión. Esta es una herramienta privada explícitamente autorizada, no
un endpoint que permita saltarse Better Auth.

Cada lote de hasta 25 artículos toma bloqueos ordenados y una exclusión consultiva,
revalida los documentos y crea variante, saldo inicial, movimiento, decisión y
auditoría en una transacción corta. No hay llamadas de Storage durante transacciones.
La imagen compartida se verifica o sube antes. IDs deterministas y huellas de decisión
impiden crear otra variante, volver a sumar stock o aceptar una operación diferente.
Un reintento explícito del mismo plan reutiliza las decisiones; no restablece stock
consumido ni modifica artículos ya convertidos. `--verify` exige el estado inicial
exacto, de modo que cambios posteriores impiden declarar una repetición íntegra.
Ante fallo no se reintenta automáticamente; se inspecciona el estado comprometido.

La primera ejecución confirmó los 42 lotes, pero su verificación se detuvo por una
comparación de fechas serializadas en formatos distintos. El verificador corregido
reconstruye únicamente el valor original de `is_active` dentro de PostgreSQL y
compara las huellas JSONB completas contra el respaldo. Detecta incluso cambios de
un microsegundo y no omite columnas. No requiere repetir las escrituras.
Al actualizar este verificador se conserva el manifiesto original como
`manifest-v1.json`; el manifiesto actual registra su huella y el nuevo commit.
El plan, el respaldo, sus huellas y los módulos de selección y conversión no cambian.

## Recuperación acotada

```powershell
node --conditions=react-server scripts/catalog/recover-provisional.mjs
# Solo después de revisar la inspección y autorizar la reversión:
node --conditions=react-server scripts/catalog/recover-provisional.mjs --apply-backup <SHA-del-respaldo>
```

La inspección es de solo lectura. La restauración es transaccional y solo procede
si no existen pedidos, revisiones, promociones, reservas, movimientos posteriores
ni cambios de precio, SKU, atributos, fotos o fuente documental. Restaura los
productos originales y elimina únicamente variantes, saldos, movimientos y decisiones
pertenecientes a este plan. Conserva toda la auditoría y añade el evento de recuperación.
Las taxonomías compartidas permanecen activas para no desactivar otros productos.
La imagen genérica compartida queda pendiente de eliminación explícita tras comprobar
que no existan referencias. No es una restauración indiscriminada de toda la base.
Si el COMMIT resulta incierto se exige inspección independiente y no se repite.

## Pruebas y límites de las demostraciones

Las pruebas automáticas utilizan un esquema efímero, administrador sintético y
configuración comercial sintética: conversión/repetición, precio/costo/stock, carrito,
checkout idempotente, reserva, exclusión en producción, rollback y recuperación.
También comprueban autorización, CSRF, lectura y aprobación por HTTP real de Next.
No utilizan las credenciales ni la sesión del propietario.

En el esquema de la tienda no se inventan WhatsApp, medios de pago, tarifas ni
políticas. Si esos ajustes siguen pendientes, el catálogo y carrito son demostrables,
pero el checkout permanece bloqueado hasta configurarlos expresamente desde
`/admin/configuracion`. Una ejecución sintética satisfactoria no habilita ventas reales.
La aplicación del puerto 3001 se actualiza por copia de código confirmado, con respaldo
reversible y comprobación de que secretos y ACL no cambian. No se publica en Vercel.
