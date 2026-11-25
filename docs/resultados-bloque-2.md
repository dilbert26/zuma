# Bloque 2: persistencia PostgreSQL verificada

Fecha: 25 de noviembre de 2026. Alcance autorizado: solo el proyecto independiente
zuma-development, referencia emdbwbiybqbotwdtlula. Bloque 3 no iniciado.

## Destino y migración

Se comprobó la referencia del Dashboard proporcionada por el propietario contra el
usuario del pooler y la configuración local. El proyecto original está prohibido
por su huella de referencia y no recibió conexiones durante esta ejecución.
PostgreSQL 17.12; conexión Session pooler 5432; TLS cliente autorizado con el CA nuevo
y rejectUnauthorized: true. No se modificaron certificados ni configuración TLS.
El tramo interno pooler-servidor sigue sin acreditarse cifrado, según el diagnóstico
anterior; no se presenta el TLS del cliente como prueba de todos los saltos internos.

0001_catalog.sql fue revisada y aplicada una vez, dentro de su transacción. Se conserva
sin modificar, incluida su cabecera histórica de preparación; el estado aplicado se
registra aquí y en el marcador del esquema. No reescribir una migración aplicada.

SHA-256 aplicado:

```text
68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb
```

Se crearon zuma.brands, zuma.categories, zuma.products y zuma.product_variants, con
propietario postgres. Verificación real: 4 claves primarias, 3 foráneas, 4 restricciones
únicas, 21 CHECK y 11 índices, incluidos los asociados a PK/UNIQUE.

El comentario del esquema registra propósito, referencia y hash aplicado. Cada
sentencia inicial se envía separadamente en el mismo cliente y transacción. La
separación es específica de este SQL fijado por hash, sin funciones ni semicolones
en literales; no se presenta como un parser general de migraciones.

## Roles y límites efectivos

La preparación utilizó exclusivamente la conexión administrativa del proyecto nuevo.
Se creó zuma_app con credencial independiente: LOGIN, NOSUPERUSER, NOCREATEDB,
NOCREATEROLE, NOREPLICATION, NOBYPASSRLS y NOINHERIT; sin membresías.

| Permiso runtime                                                      | Resultado verificado |
| -------------------------------------------------------------------- | -------------------- |
| USAGE sobre zuma                                                     | Sí                   |
| SELECT, INSERT y UPDATE sobre las cuatro tablas                      | Sí                   |
| CREATE sobre zuma                                                    | No                   |
| DELETE y TRUNCATE sobre las cuatro tablas                            | No                   |
| Creación en public/otros esquemas y privilegios cruzados comprobados | No                   |

No se modificaron permisos de otros esquemas ni servicios. La contraseña runtime se
generó aleatoriamente y se guardó exclusivamente en .env.zuma-development.runtime.local.
Ese archivo, la configuración administrativa y el CA están ignorados por Git,
Prettier y el paquete Vercel. No se publican URI, contraseñas ni contenidos del CA.
Los permisos anteriores no equivalen a una prohibición de todos los privilegios
implícitos de PostgreSQL, como el acceso permitido a catálogos del sistema.

Antes de enviar consultas/escrituras se comprueban el registro fijado, los parámetros
de la conexión, el TLS y current_database/current_user mediante el mismo cliente.
Esto incluye COMMIT. BEGIN, SET LOCAL de los límites conocidos y ROLLBACK son controles
de sesión: no se bloquea la reversión de una transacción abortada intentando leer
primero dentro de ella. No hay fallback a DATABASE_URL ni al proyecto original.

## Integraciones reales

Se ejecutó npm run test:integration. Preparación inicial: código 0 y 72,258 segundos;
creó esquema/rol y limpió 43 filas sintéticas. El capturador inicial no conservó el
resumen numérico, por lo que se repitió la batería para comprobarlo y verificar
reproducibilidad. Un error de codificación del auxiliar temporal se corrigió antes
de arrancar esa repetición; ese intento no ejecutó SQL.

Repetición verificada: **17 superadas, 0 fallidas, 0 omitidas, 0 canceladas; código 0;
66,520 segundos**. No recreó esquema ni rol. Registró 192 verificaciones de destino,
incluidas consultas de lectura, y limpió sus 43 filas sintéticas. La primera
ejecución registró 205 verificaciones, incluida la preparación inicial.

| Caso                                                       | Resultado |
| ---------------------------------------------------------- | --------- |
| Tablas, claves y relaciones                                | Superado  |
| Índices de catálogo y relaciones                           | Superado  |
| Repetición de migración bloqueada, esquema conservado      | Superado  |
| Runtime sin DDL ni borrado físico                          | Superado  |
| CRUD y desactivación de marcas/categorías                  | Superado  |
| Creación y modificación de productos/variantes             | Superado  |
| Publicación y consultas públicas sin costos privados       | Superado  |
| Taxonomías inactivas ocultan productos sin borrarlos       | Superado  |
| Desactivación lógica del producto                          | Superado  |
| Publicación sin variantes activas revierte                 | Superado  |
| No desactivar la última variante publicada                 | Superado  |
| Desactivaciones concurrentes conservan una variante activa | Superado  |
| Unicidad de SKU y slugs                                    | Superado  |
| FK y borrado de padres referenciados                       | Superado  |
| CHECK monetarios e imagen obligatoria                      | Superado  |
| Rollback de callback y reutilización de conexión sana      | Superado  |
| Identificadores ausentes y errores controlados             | Superado  |

No se ensayó inventario ni reserva de la última unidad: esas funcionalidades todavía
no existen. La prueba concurrente se refiere a variantes activas del catálogo.

## Limpieza y comprobaciones

La limpieza registró IDs retornados por creaciones reales y eliminó solo esas filas
mediante parámetros, hijos antes que padres y dentro de una transacción. No se usó
DROP ni TRUNCATE ni se borró información previa. Un destino con filas desconocidas
se bloquea; no se limpia automáticamente para reutilizarlo.

Verificación final mediante READ ONLY: cero filas en las cuatro tablas, marcador
correcto, propietario esperado, cero bloqueos advisory de la batería, cero consultas
activas y cero sesiones idle in transaction de la ejecución. Conexiones cerradas.
El pooler del proveedor puede mantener sus conexiones internas ociosas; no se
administran ni se terminan procesos del proveedor.

Otras comprobaciones locales:

- npm run test:unit: 62 superadas, 0 fallidas, código 0. Incluye pruebas simuladas;
  14 casos verifican configuración y guardas, sin demostrar por sí solos persistencia.
- npm run test:preview: 6 superadas, 0 fallidas, código 0.
- npm run check: ESLint sin advertencias, tipos y formato correctos; código 0.
- npm run build: compilación local correcta, sin credenciales cargadas; código 0.
- Sintaxis y git diff --check correctos. Los avisos ESM de Node siguen documentados;
  no se cambió package.json para ocultarlos ni se debilitaron controles.

## Estado y siguientes límites

La infraestructura y repositorios del Bloque 2 quedan comprobados en este destino.
No se modificó src/lib/db.ts ni la publicación de Zuma: la interfaz pública sigue
siendo demostrativa y no registra pedidos. El pool original sigue conservado.

Antes de conectar futuras funcionalidades locales al catálogo real, seleccionar de
forma explícita la configuración runtime de desarrollo, sin introducir credenciales
administrativas en la aplicación ni usar por accidente .env.local del proyecto original.
Esto no habilita panel, autenticación, migraciones de producción ni ventas reales.

No se ejecutaron git add, commit, push o despliegues. El código de negocio y la
demostración siguen pendientes de revisión y commits locales según el plan aprobado.
No se actualizaron workflows ni el detector. La migración, credenciales originales,
CA, AGENTS.md e índice Git conservaron sus huellas. Se retiró el auxiliar temporal.

La cobertura corresponde a estos casos y entorno; no es una garantía universal ni
sustituye pruebas futuras de autorización, pedidos, inventario o recuperaciones.
