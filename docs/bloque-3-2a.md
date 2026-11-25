# Etapa 3.2A: preparación local de autenticación PostgreSQL

Estado: preparación local, sin conexiones remotas, migraciones, cuentas ni rutas de
autenticación habilitadas. No cambia la tienda demostrativa ni su publicación.
Las comprobaciones SQL descritas aquí siguen pendientes de ejecución autorizada.

## Revisión de Better Auth 1.7.28

Se revisaron el esquema `getAuthTables`, los tipos de hooks, el adaptador PostgreSQL,
la creación de sesiones y los handlers de la versión instalada. El catálogo continúa
con pg y SQL parametrizado. No se instala ni importa Kysely directamente en la aplicación.

0002 prepara cinco tablas de Better Auth y dos de administración, todas en `zuma`:

| Tabla                   | Permisos runtime preparados        |
| ----------------------- | ---------------------------------- |
| admin_auth_user         | SELECT                             |
| admin_auth_account      | SELECT                             |
| admin_auth_session      | SELECT, INSERT, UPDATE, DELETE     |
| admin_auth_rate_limit   | SELECT, INSERT, UPDATE, DELETE     |
| admin_auth_verification | Ninguno hasta aprobar recuperación |
| admin_identity          | SELECT                             |
| admin_audit_events      | SELECT, INSERT                     |

El esquema debe permitir USAGE a zuma_app, sin CREATE ni propiedad de tablas. El rol
no debe tener membresías, herencia, superusuario, creación de bases/roles, replicación
o bypass de RLS. El catálogo conserva SELECT/INSERT/UPDATE, sin DELETE/TRUNCATE.
No se concede nada sobre otros esquemas ni se cambian roles desde esta etapa.

Los nombres y tipos de columnas se comparan con la biblioteca instalada. Los IDs
de autenticación son texto, las fechas timestamptz y el contador temporal del
limitador bigint. Unicidad de correo, token y proveedor/cuenta, las FK y los índices
se conservan. No hay secuencias que requieran grants adicionales.
Estos controles estáticos no sustituyen ejecutar SQL y comprobar permisos efectivos.

La biblioteca usa el search_path del pool cuando recibe un pg.Pool. Las opciones
preparadas exigen search_path=zuma y rechazan pools/TLS ajenos. Antes de activarla se
deben verificar current_schema, identidad y canal TLS en el mismo cliente real, así
como las consultas generadas por el adaptador. No ejecutar su migrador automático.

Better Auth 1.7.28 propone 24 horas cuando rememberMe=false. El hook configurado
limita expiresAt a ocho horas desde createdAt antes de persistir, sin ampliar una
caducidad más corta. El SQL también exige ese máximo. El autorizador existente
vuelve a aplicar el límite y consulta el vínculo administrativo habilitado.
cookieCache y renovación permanecen deshabilitados. No se han creado sesiones reales.

Registro, recuperación, cambios de identidad/perfil y verificación de correo siguen
bloqueados. Los permisos de esas funciones se revisarán cuando se apruebe habilitarlas.
La auditoría solo permite tipos/operaciones/campos enumerados y nunca valores privados.
Su atomicidad con el CRUD sigue pendiente de integrar en una única transacción.

## Cargador runtime explícito

`src/config/development-runtime.ts` recibe un diccionario de variables de servidor
y el contenido CA suministrado por un futuro lector seguro. No lee process.env de
forma implícita, no abre archivos, no construye pools y no conecta.

Entradas obligatorias, sin valores secretos de ejemplo:

- NODE_ENV: development.
- ZUMA_DEV_PROJECT_REF: emdbwbiybqbotwdtlula.
- ZUMA_DEV_RUNTIME_URL: conexión directa o pooler de sesión, rol zuma_app y puerto 5432.
- ZUMA_DEV_AUTH_ORIGIN: origen loopback local exacto aprobado.
- ZUMA_DEV_AUTH_SECRET: clave de firma que deberá aprovisionarse posteriormente.

VERCEL debe estar ausente. DATABASE_URL, BETTER_AUTH_SECRET y ZUMA_DEV_ADMIN_URL no
completan valores ausentes. No usar variables NEXT_PUBLIC_ para configuración privada.
El resultado solo pertenece al servidor: no serializarlo ni incluirlo en props/logs.
No se crean ni modifican archivos de entorno. Las credenciales existentes de
migraciones y el archivo runtime de contraseña del Bloque 2 permanecen separados.
La nueva URL runtime y la clave aún no están configuradas por este trabajo.

La CA conserva rejectUnauthorized=true; solo se valida su formato localmente.
Lectura segura del certificado real, verificación criptográfica del canal, secreto
operativo y comprobación de privilegios sobre el servidor requieren autorización 3.2B.

## Fixture remoto y preservación de datos

Importar el fixture ya no lee archivos privados ni conecta. Ejecutarlo requiere un
opt-in explícito ZUMA_RUN_REMOTE_INTEGRATION con la referencia de desarrollo fijada,
además de autorización humana. Esta variable no acredita por sí sola el destino.
Se conservan la validación del endpoint, TLS y el guard que verifica el mismo cliente
antes de las consultas/escrituras, incluida la limpieza y COMMIT.

El fixture no aplica migraciones, crea roles, genera contraseñas ni concede permisos.
Comprueba los permisos efectivos ya preparados y bloquea si son distintos. Se elimina
el GRANT sobre todas las tablas, que habría permitido modificar identidad y auditoría.

`schema-contract.mjs` reconoce dos estados exactos revisados:

1. Marcador original de 0001 y sus cuatro tablas de catálogo.
2. Marcador de versión 2, huellas fijadas de 0001/0002 y exactamente once tablas.

El segundo marcador es una propuesta local; no se escribe automáticamente en la base.
El propietario deberá autorizar su actualización junto con 0002. No basta con que un
nombre de tabla aparezca en el servidor: se verifican marcador, propietario y conjunto
exacto. Tablas faltantes, extras, fuentes cambiadas o destinos ajenos bloquean.
La comprobación remota detallada de columnas/constraints de autenticación será 3.2B.

Cada ejecución usa slugs/SKU únicos y registra UUID solo después de creaciones
satisfactorias. La limpieza elimina únicamente esos UUID, con parámetros y orden de
dependencias, dentro de una transacción. Nunca trunca tablas ni toca datos de auth.
Ya no exige que el catálogo completo esté vacío ni borra información preexistente.
Los listados limitados de las regresiones siguen requiriendo un conjunto de ensayo
acotado; no usar una base con datos comerciales para probarlos.
Si se pierde la respuesta de una creación, su persistencia puede resultar ambigua:
se requiere revisión de datos sintéticos residuales, nunca una limpieza general.

## Provisión futura del único administrador

No hay script ejecutable de provisión en 3.2A. Procedimiento propuesto, sujeto a aprobación:

1. Autorizar destino exacto, SQL/grants revisados y revisión de privilegios efectivos.
2. Verificar TLS y referencia en lectura antes de cualquier escritura. Aplicar 0002
   con credenciales de migraciones separadas del runtime y registrar su huella/marcador.
3. Aprobar correo del propietario, procedimiento de entrega de contraseña y clave de
   firma. Introducirlos localmente por un canal protegido, sin chat, argumentos de CLI,
   logs ni archivos versionados. No generar esos valores durante la preparación.
4. Revisar una herramienta de provisión de un solo uso que use el hasher oficial
   `better-auth/crypto` 1.7.28. No implementar hashing propio ni habilitar sign-up público.
5. Dentro de una transacción y bloqueo de exclusión, exigir ausencia de identidades
   previas y crear user, account de proveedor credential cuyo accountId sea el userId,
   y el único vínculo admin_identity. No marcar emailVerified sin verificar el correo.
6. No usar zuma_app para insertar usuarios/cuentas ni conservar credenciales elevadas
   en el servidor web. Cerrar conexiones y comprobar que el runtime sigue limitado.
7. Autorizar por separado las pruebas de login/logout, revocación y duración real.

No eliminar ni sustituir identidades existentes ante conflictos. Un fallo requiere
rollback o diagnóstico de resultado ambiguo, nunca un reintento ciego de provisión.
Recuperación, correo, controles por cuenta y seguridad en producción siguen pendientes.

## Verificación local y límites

Pruebas unitarias de contratos, configuración, límite de sesiones, permisos declarados,
limpieza acotada y el motor real con almacenamiento simulado en memoria. No se montan
rutas HTTP en Next.js. Las peticiones sintéticas usan Request directamente en memoria.
Las regresiones de autorización/auditoría y las de la tienda se conservan.

Las pruebas PostgreSQL de catálogo permanecen preparadas, pero no ejecutadas en esta
etapa. Los resultados de memoria/mocks no demuestran transacciones, bloqueos, permisos,
cookies o revocación en PostgreSQL real. Ningún resultado acredita cobertura absoluta.
Los resultados reales de comandos y del escaneo local se informan al cerrar la etapa.
