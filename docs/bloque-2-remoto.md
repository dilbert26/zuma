# Bloque 2: PostgreSQL remoto y código reproducible

**Cierre del 25 de noviembre:** se completó la persistencia y las 17 pruebas reales
en emdbwbiybqbotwdtlula, con autorización expresa y sin modificar producción.
[Resultados y límites](resultados-bloque-2.md). Los estados pendientes siguientes
se conservan como antecedentes del proceso.

**Actualización del 25 de noviembre:** el propietario creó y autorizó el proyecto
independiente zuma-development. Su referencia y credenciales aún deben configurarse
y verificarse; ver [conexion-zuma-development.md](conexion-zuma-development.md).
La batería de 17 casos ya usa un fixture remoto que no inicia PostgreSQL local.
Los párrafos siguientes conservan el diagnóstico y plan anterior como antecedente.

Estado al 24 de noviembre de 2026: preparación local y diagnóstico remoto de lectura.
No se ha autorizado un destino de escritura. No ejecutar migraciones, GRANT, CREATE,
pruebas de integración ni limpieza sobre la conexión remota actual.

## Diagnóstico comprobado

Consulta mediante pg, con los parámetros existentes exclusivamente en memoria,
CA existente y rejectUnauthorized: true. Sesión con default_transaction_read_only=on,
BEGIN READ ONLY y cierre con ROLLBACK. Solo catálogos de PostgreSQL; sin leer filas
comerciales ni publicar URL, contraseña o certificado.

| Propiedad                                                      | Resultado                                   |
| -------------------------------------------------------------- | ------------------------------------------- |
| Servidor                                                       | PostgreSQL 17.12, endpoint pooler existente |
| Base / usuario                                                 | postgres / zuma_app                         |
| Esquema de sesión / aplicación                                 | public / zuma                               |
| CONNECT / TEMPORARY                                            | Sí / sí; no se crearon objetos temporales   |
| CREATE en la base, public y zuma                               | No                                          |
| Superusuario, CREATEDB, CREATEROLE, REPLICATION y BYPASSRLS    | No                                          |
| Membresías de roles                                            | Ninguna                                     |
| Relaciones del esquema zuma                                    | Ninguna                                     |
| Creación en otros ocho esquemas de servicios                   | No                                          |
| Funciones SECURITY DEFINER de usuario ejecutables por este rol | Ninguna                                     |
| TLS cliente al pooler                                          | Cifrado, certificado autorizado             |

pg_stat_ssl vuelve a indicar ssl=false en el tramo observado por PostgreSQL.
No contradice el TLS cliente comprobado: no acredita cifrado entre pooler y servidor.
No se atribuye una finalidad de desarrollo a la base por estar vacío zuma.

## Aislamiento recomendado

Elegir un proyecto Supabase independiente, vacío y dedicado a desarrollo/ensayo,
propuesto como zuma-development. Usar solo PostgreSQL con pg; no SDK, Auth, REST ni
Storage de Supabase. No vincular este entorno a Vercel de producción ni automatizar
migraciones por GitHub. No copiar datos, usuarios administrativos ni secretos de la base actual.

El nombre del proyecto es una propuesta, no una identidad autorizada. El esquema
seguirá siendo zuma. Preferir la misma versión mayor PostgreSQL que el destino actual;
si el proveedor entrega otra versión, registrarlo y comprobar compatibilidad antes de migrar.

| Alternativa                                    | Coste publicado orientativo                                                                                   | Evaluación                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Proyecto independiente Free                    | USD 0 si hay cuota libre; máximo dos proyectos activos, 500 MB por base y pausa por inactividad de una semana | Recomendado para esta etapa con datos sintéticos; no presupone cuota disponible ni respaldos automáticos   |
| Proyecto independiente en organización de pago | Pro desde USD 25/mes; proyecto Micro adicional desde aproximadamente USD 10/mes, sujeto a créditos y consumos | Alternativa si no hay cuota Free; requiere aprobar presupuesto                                             |
| Rama persistente                               | Branching en Pro o superior; Micro desde USD 0,01344/h, unos USD 9,68 por 30 días, más otros consumos         | Aislada, pero añade ciclo de vida y riesgo de fusión/despliegue hacia el proyecto base; no necesaria ahora |

Las ramas no quedan cubiertas por Spend Cap. Una rama sin datos no implica ausencia
de configuración heredada; hay que revisar configuración y migraciones antes de usarla.
No activar Include data, integración GitHub ni Merge. La migración actual no está en
supabase/migrations y no se asume que Branching la descubrirá automáticamente.

La cuenta no está conectada a una herramienta administrativa de Supabase en esta
sesión. SQL no revela plan, facturación o cuota de proyectos. Por tanto, Branching
existe como producto, pero su disponibilidad en esta organización no está comprobada.
Revisar en Dashboard organización > Billing/Subscription y proyectos activos antes
de aprobar una creación. No solicitar tokens ni contraseñas por el chat.

Fuentes oficiales consultadas:

- [Precios y cuotas](https://supabase.com/pricing).
- [Costos de Branching](https://supabase.com/docs/guides/platform/manage-your-usage/branching).
- [Funcionamiento de ramas](https://supabase.com/docs/guides/deployment/branching).

La propuesta anterior de una segunda base zuma_dev dentro del proyecto actual queda
sustituida. No crear esa base: no separa el proyecto ni sus recursos y exige revisar
limitaciones del pooler, Dashboard, servicios y permisos del proveedor.

## Autorización y secuencia pendiente

1. Autorizar expresamente proyecto, organización, región, plan/coste y finalidad exclusiva
   de desarrollo. Registrar project ref y huella del endpoint antes de cualquier escritura;
   el hostname del pooler puede ser compartido, por lo que no identifica por sí solo un proyecto.
2. Verificar destino nuevo mediante conexión TLS de lectura, identidad de base/rol,
   catálogo de objetos y ausencia del esquema zuma. Comparar también project ref y
   datos de conexión del Dashboard; una variable de entorno no acredita autorización.
3. Con autorización específica, aprovisionar un rol migrador limitado al esquema de
   aplicación y zuma_app como runtime restringido dentro del proyecto nuevo. No cambiar
   permisos de la base actual. Auditar PUBLIC, membresías y funciones ejecutables;
   el runtime no debe ser propietario, crear objetos, borrar físicamente ni administrar roles.
4. Registrar versiones y SHA-256 de las migraciones; aplicar 0001_catalog.sql una sola
   vez en el destino nuevo autorizado. No agregar IF NOT EXISTS para ocultar un esquema
   inesperado. No borrar ni adaptar un esquema existente automáticamente.
5. Revisar grants de USAGE y SELECT/INSERT/UPDATE solo sobre las tablas de zuma. No
   conceder permisos sobre auth, storage, public u otros servicios.
6. Adaptar las 17 pruebas al destino remoto de ensayo ya autorizado. El fixture actual
   solo crea clústeres privados Linux: no recibe URLs y no se sustituirá DATABASE_URL
   para hacerlo funcionar. Separar migración, provisión de roles y ejecución del runtime.
7. Antes de cada ejecución verificar identidad/propósito y las condiciones autorizadas
   de preparación y limpieza. No reutilizar el esquema de desarrollo con datos que
   deban conservarse para ensayos destructivos. Acordar primero un destino desechable
   separado o una ejecución inicial vacía; detenerse si aparece información desconocida.
8. Ejecutar realmente integridad SQL, CRUD, permisos, concurrencia, rollback y consultas
   públicas sin costos. Cerrar conexiones y registrar resultados seguros. Un mock de pg
   no acredita estas propiedades en PostgreSQL ni el comportamiento del pooler.

Las credenciales del entorno nuevo serán distintas y se gestionarán fuera de Git.
Mantener TLS verificado; no alterar db.ts, su CA ni las variables Vercel de producción.
La conexión directa o pooler de sesión es preferible para aprovisionar/migrar, cuando
la conectividad lo permita. Revisar por separado el pooler transaccional para el runtime.

## Migración y repositorios revisados

0001_catalog.sql conserva cuatro tablas, cuatro PK, tres FK RESTRICT, unicidad de slugs
y SKU, tres índices de relaciones, importes bigint en centavos, comprobaciones de
estado/imagen y revocaciones de PUBLIC limitadas a zuma. Está envuelta en BEGIN/COMMIT.
No fue ejecutada. Su huella queda registrada en el manifiesto de la demostración.
CREATE SCHEMA zuma fallaría en el destino actual, donde ya existe: no es un defecto
que deba resolverse con una migración automática sobre esa base.

La coherencia entre productos y variantes se protege mediante bloqueos del producto
en el repositorio, no mediante triggers. Las escrituras SQL que omitan el repositorio
no tienen esa garantía entre tablas. La prueba concurrente real sigue pendiente.
La validación de URL SQL es más amplia que la validación Zod: mantener las entradas
de aplicación validadas y no presentar el CHECK como un validador completo de URLs.

Las consultas públicas enumeran sus campos y no seleccionan acquisition_cost_cents.
Se añaden regresiones de BEGIN, límites transaccionales, pérdida de respuesta COMMIT,
errores internos, costos anidados y parámetros del listado, utilizando clientes ficticios.
Un COMMIT con respuesta perdida es ambiguo: se bloquea, descarta el cliente y no se
reintenta automáticamente. El intento de ROLLBACK posterior no prueba que no se confirmó.

## Código versionado y despliegues

[Manifiesto de la demostración](releases/demo-2026-11-24.json) conserva las huellas SHA-256
de los 38 archivos locales que se compararon con el Preview y la producción publicados.
No es un manifiesto firmado por Vercel ni un commit. El HEAD de seguridad anterior
no contiene esa interfaz: sourceCommittedAtDeployment es false deliberadamente.

El manifiesto conserva la procedencia de los archivos; no garantiza builds idénticos
byte a byte. Vercel usa actualmente Node 26.x y el entorno local Node 24.19.0; quedan
por revisar la unificación del runtime y las dependencias de descarga de fuentes.
No se cambian configuraciones remotas durante este bloque.

Propuesta de commits locales para revisión, sin ejecutar git add ni commit:

1. feat(catalog): add validated catalog model and PostgreSQL repositories — modelo,
   esquemas, migración, repositorios, pruebas y documentación comercial; dependencia
   Zod/lock y configuración TS aprobadas. Mantener juntos sus requisitos de ejecución.
2. feat(storefront): add demonstration storefront — interfaz, recursos, configuración
   de muestras, exclusiones Vercel y pruebas visuales/HTTP. Separar los scripts de
   package.json mediante hunks revisados para no dejar scripts con archivos ausentes.
3. docs(dev): record remote isolation and deployed source manifest — decisiones de
   infraestructura y procedencia de la demostración.

Antes de confirmar: revisar cada diff, secretos con el detector autorizado, calidad
y archivos incluidos; aprobar explícitamente los commits. Un push requiere otra
autorización y revisión de Actions y despliegues Vercel existentes: no habilitar un
nuevo flujo automático ni suponer que push a main es una operación solo de respaldo.
No reconfigurar ZUMA_SECURITY_TRUSTED_SHA por estos cambios de negocio sin revisión.

## Antes de autenticación administrativa

Completar las integraciones en destino aislado y revisar permisos reales; seleccionar
proveedor de correo y política de sesiones/recuperación; definir aprovisionamiento del
único administrador y límites de intentos. No activar autenticación ni panel sobre la
demostración. La retención de respaldos de 30 días y restauraciones sigue pendiente;
el plan Free no proporciona ese requisito automáticamente.

## Resultados locales de esta revisión

| Comprobación                | Resultado real                                                    |
| --------------------------- | ----------------------------------------------------------------- |
| Diagnóstico remoto          | Código 0; solo lectura y TLS cliente autorizado                   |
| npm run test:unit           | 48 superadas, 0 fallidas; código 0; incluye clientes pg simulados |
| npm run test:preview        | 6 superadas, 0 fallidas; código 0                                 |
| npm run test:integration    | 0 ejecutadas, 17 omitidas; código 0; no acredita integración      |
| npm run check               | Lint, typecheck y format:check correctos; código 0                |
| npm run build               | Compilación local correcta; código 0; sin publicar                |
| Sintaxis y git diff --check | Código 0                                                          |

La verificación local anuló la carga automática de .env y bloqueó lecturas de
credenciales/certificados mediante un preload temporal; no alteró Next.js instalado.
Solo el diagnóstico de lectura usó la configuración de conexión autorizada.
Permanece el aviso MODULE_TYPELESS_PACKAGE_JSON de Node: no se cambió el tipo de
módulos del proyecto para ocultarlo. No se repitieron las baterías del detector,
cuyo código no cambió, ni se ejecutó un análisis nuevo del índice real.
