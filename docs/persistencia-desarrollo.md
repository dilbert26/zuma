# Persistencia de desarrollo: bloque 2

**Plan vigente:** [Bloque 2 remoto](bloque-2-remoto.md). Recomienda un proyecto Supabase
independiente, pendiente de autorizar su destino y costes. El diagnóstico de lectura
ya se ejecutó; no se aplicaron migraciones ni pruebas de escritura remotas. El resto
de este documento conserva el estado histórico del primer trabajo del bloque.

**Cambio de plan posterior:** no instalar PostgreSQL ni Docker localmente. El diagnóstico
remoto autorizado y la propuesta de desarrollo separado están documentados en
[vista-previa-y-postgresql-remoto.md](vista-previa-y-postgresql-remoto.md).
Las instrucciones del fixture Linux que siguen se conservan como antecedente técnico;
no autorizan instalarlo ni ejecutar las pruebas contra la base remota actual.

Estado: repositorios y pruebas preparados; integración PostgreSQL pendiente de un
entorno autorizado. No hay conexión ni migración ejecutada sobre ninguna base.
No se autoriza avanzar a autenticación, panel, tienda, publicación o producción.

## Diagnóstico del entorno

No se encontraron psql, postgres, initdb, pg_ctl ni Docker en el entorno Windows
consultado. Tampoco aparecieron binarios PostgreSQL/Docker en Ubuntu WSL x86_64,
incluida la ubicación habitual /usr/lib/postgresql. Esto no demuestra que no exista
una base en otra ubicación: significa que no se dispone de una base aislada verificada.
No se consultó DATABASE_URL ni se abrieron archivos de entorno, credenciales o CA.

Propuesta pendiente de autorización: PostgreSQL de los repositorios oficiales firmados
de Ubuntu WSL y Node 24.19.0 portable oficial verificado para ejecutar las pruebas Linux.
No se instaló nada. No se modifica configuración del sistema sin esa autorización.
Una instalación de paquetes puede crear servicios/clústeres predeterminados: antes
de ejecutarla se deberá revisar ese efecto y mantenerlos separados del clúster de ensayo.

## Repositorios y composición

src/repositories/catalog.ts exporta CatalogRepository. Recibe por constructor un pool
compatible con pg; construirlo no conecta. Mantiene server-only y no importa db.ts.
Cuando exista una operación del servidor autorizada, recibirá el pool original de
src/lib/db.ts; no se ha sustituido, trasladado ni alterado esa conexión o su TLS.

| API                                                    | Responsabilidad                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| brands/categories.create, get, list, update, setActive | Crear, consultar, reemplazar y activar/desactivar taxonomías                     |
| createProduct, updateProduct, deactivateProduct        | Crear borrador/desactivado, reemplazar datos y desactivar sin borrar             |
| createVariant, updateVariant, deactivateVariant        | Variantes, códigos, importes y modalidad; no trasladar variantes entre productos |
| getAdminProduct                                        | Agregado privado con costos y variantes inactivas                                |
| getPublicProduct, listPublicProducts                   | Solo publicados visibles, columnas públicas y contrato estricto                  |

Las actualizaciones son reemplazos completos, no PATCH. En taxonomías y variantes
se exige isActive explícito al actualizar para evitar reactivaciones por omisión.
El listado es acotado (1..100); no se añade todavía búsqueda, filtros ni paginación de UI.
La identificación de escrituras se genera con crypto.randomUUID y se valida al consultar.

Todos los datos externos viajan en parámetros $1..$n. Los identificadores de tabla
interpolados provienen exclusivamente de dos literales internos: zuma.brands y
zuma.categories. No se aceptan nombres SQL desde formularios ni parámetros de API.
No se introduce un ORM ni un repositorio genérico configurable por el cliente.

Los repositorios no sustituyen autenticación/autorización. No existen endpoints que
los expongan. El bloque 3 deberá comprobar permisos antes de cada operación protegida.

## Transacciones y publicación

database.ts conserva un cliente pg para BEGIN, operación y COMMIT/ROLLBACK; siempre
libera ese cliente y destruye conexiones no recuperables. No usa pool.query para
transacciones. Comprueba que COMMIT no haya respondido ROLLBACK. Un error de commit
puede tener resultado incierto: se bloquea y no hay reintento automático.

La función callback de withTransaction debe usar el cliente recibido. Invocar métodos
de otro repositorio construido con el pool dentro del callback no los incorpora a
esa transacción; los futuros servicios compuestos deberán respetar esa frontera.

Las transacciones tienen lock_timeout local de 3 s y statement_timeout local de 10 s.
No se cambia la configuración PostgreSQL remota ni la del pool existente.

Las modificaciones de producto/variante bloquean primero el producto con FOR UPDATE.
Las altas de variante verifican bajo ese bloqueo el máximo técnico de 1000 por producto.
Publicar comprueba foto, variante activa y taxonomías activas. No se crea directamente
un producto publicado sin variantes: primero borrador, variantes y después publicación.
Desactivar la última variante activa de un publicado falla sin cambiar su estado.
El mismo bloqueo serializa dos desactivaciones concurrentes sobre el producto.

No hay borrado físico mediante los repositorios. Marcas/categorías incorporan is_active:
desactivarlas oculta sus productos en la lectura pública sin borrar ni modificar el
estado comercial del producto. Reactivarlas puede volver a mostrar publicados válidos.
La lectura administrativa conserva esas relaciones e historial futuro.

Esta disciplina corresponde a las escrituras del repositorio; SQL privilegiado externo
puede saltarla. La migración aún no contiene un trigger entre tablas para exigir una
variante activa al publicar. La lectura pública exige también EXISTS de variante activa.
No se afirma que esa regla esté impuesta universalmente en PostgreSQL.

## Separación pública/privada

La consulta pública enumera columnas y no selecciona acquisition_cost_cents. Genera
un agregado en una sola sentencia/snapshot, filtra estado y activación, y convierte
precios bigint a text. Zod valida un contrato público estricto también en objetos
anidados: una columna privada inesperada provoca bloqueo, no serialización accidental.

No se aplica la proyección pública al resultado de SELECT * ni se cargan costos para
eliminarlos después. La consulta administrativa es independiente y explícita.
Los DTO mantienen importes como cadenas canónicas de centavos, nunca floats.

Se normalizan errores SQLSTATE a códigos controlados. No se propagan mensajes del
controlador, SQL, parámetros, detalles ni causas que puedan contener datos privados.
Los validadores rechazan NUL antes de enviarlo a campos text de PostgreSQL.

## Migración revisada

0001_catalog.sql sigue siendo la primera migración, aún no aplicada. Se añadieron
is_active a marcas y categorías y una revocación explícita de permisos PUBLIC sobre
las tablas nuevas. Se conservan claves, relaciones, límites monetarios, índices y
restricciones del bloque 1; no se concede DDL al backend ni se crean roles reales.

La revisión estática no equivale a ejecutar SQL. CREATE SCHEMA zuma falla ante un
esquema existente; no hay IF NOT EXISTS ni adaptación automática a una base desconocida.
La migración usa su propia transacción y se ejecutará completa en el clúster temporal.
El archivo versionado es la fuente de verdad; todavía no existe un ejecutor de
migraciones de aplicación con registro/checksum persistente ni una CLI para producción.
Ese procedimiento deberá cerrarse después de validar el entorno de desarrollo.

## Integración preparada, sin destinos externos

npm run test:integration ejecuta tests/integration/catalog.test.mjs.
El fixture admite únicamente Linux no root con ZUMA_TEST_PG_BIN absoluto y binarios
ya instalados/autorizados. No descarga ni instala herramientas.

Ejemplo, solo después de preparar y autorizar los binarios:

```bash
ZUMA_TEST_PG_BIN="/ruta/autorizada/postgresql/bin" npm run test:integration
```

El fixture no admite URL de conexión ni un directorio de datos existente. Crea su
propio directorio temporal fuera del proyecto y ejecuta initdb para un clúster vacío.
PostgreSQL escucha solo un socket Unix en un directorio privado 0700; TCP queda
deshabilitado y la autenticación host rechazada. Verifica rol, data_directory y
listen_addresses antes de aplicar la migración.

El pool de ensayo usa ese socket sin TLS de red; no cambia la configuración TLS
existente de Zuma y no lee certificados. Una función de contraseña sintética evita
recurrir a .pgpass. No se reutilizan cuentas o datos reales.

El fixture crea un rol runtime zuma_app sin superusuario, creación de bases/roles,
DDL o DELETE; solo USAGE del esquema y SELECT/INSERT/UPDATE sobre sus tablas.
Son roles de ese clúster recién creado, no del servidor comercial.

after cierra conexiones, detiene el clúster, verifica su parada y elimina únicamente
su temporal. La preparación fallida también intenta limpiar. Si no puede confirmar
la parada, conserva el directorio y falla. Una terminación forzada del proceso/sistema
puede impedir hooks de limpieza: revisar y detener exclusivamente el clúster temporal
identificado antes de eliminarlo, nunca un servicio o directorio ajeno.

En Windows o sin binarios configurados, los 17 casos se muestran como omitidos con
motivo explícito. Un código 0 con 17 omitidos no cumple aceptación de integración.
La ejecución real de esta etapa en Windows produjo 0 superados, 0 fallidos y 17 omitidos.
No se inició ningún servidor ni se ejecutó una migración.

## Matriz de verificación

- Unitarias: datos parametrizados, validación previa a conexión, DTO estricto, CRUD
  con ejecutor inyectado, bloqueo padre, commit, rollback y errores de limpieza.
  Son pruebas simuladas de protocolo; no interpretan SQL ni sustituyen PostgreSQL.
- Preparadas para PostgreSQL: tablas/PK/FK/índices, migración repetida, privilegios,
  CRUD real, desactivación, unicidad, CHECK, privacidad, rollback y dos modificaciones
  concurrentes que intentan desactivar las dos últimas variantes activas.
- No se prueban aún reservas de inventario, cupos o pedidos: pertenecen a sus bloques.
- server-only se conserva. Las pruebas Node habilitan la condición react-server;
  no se elimina el marcador ni se instala un cargador/framework adicional.
- Se mantienen los avisos de detección ESM de Node. Typecheck sigue siendo independiente.

Resultados locales de esta etapa (Windows, Node 24.19.0):

| Comando                  | Resultado                                                                                       | Código |
| ------------------------ | ----------------------------------------------------------------------------------------------- | ------ |
| npm run test:unit        | 42 superadas, ninguna fallida ni omitida; 25 casos nuevos de protocolo, validación y privacidad | 0      |
| npm run test:integration | 0 ejecutadas, 17 omitidas por entorno no disponible                                             | 0      |
| npm run lint             | Sin advertencias                                                                                | 0      |
| npm run typecheck        | Correcto                                                                                        | 0      |
| npm run format:check     | Correcto                                                                                        | 0      |
| npm run check            | Cadena completa correcta                                                                        | 0      |
| npm run build            | Compilación local correcta; no prueba repositorios contra PostgreSQL                            | 0      |

La primera ejecución de unidades detectó parameter properties TypeScript no soportadas
por el borrado nativo de tipos de Node. Se sustituyeron por campos explícitos y se
volvieron a ejecutar las pruebas, sin instalar transformadores ni cambiar expectativas.
Las verificaciones Next usan un preload temporal que impide cargar .env y bloquea
lecturas sensibles, con entorno de proceso restringido y telemetría desactivada.
No se modifica la configuración permanente ni se valida producción con ese entorno.

No ejecutar el bloque 3 hasta recibir autorización. La recomendación es cerrar primero
las verificaciones PostgreSQL pendientes y después abordar autenticación administrativa.
