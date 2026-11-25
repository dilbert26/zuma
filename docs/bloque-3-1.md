# Bloque 3.1: fundamentos locales de autenticación y administración

Estado: configuración y contratos locales. No hay autenticación ni panel habilitados.
No se montan rutas `/admin` o `/api/auth`, no existe instancia global de Better Auth
y no se modifica la tienda demostrativa. No se crean cuentas ni claves operativas.

## Dependencias y alcance

Better Auth 1.7.28 es la única dependencia directa nueva, fijada y con licencia MIT.
Admite Next.js 16, React 19 y pg 8. Incluye Kysely y adaptadores como dependencias
transitivas; el catálogo conserva pg y SQL parametrizado, sin ORM ni cambios de modelo.
La instalación omite scripts de ciclo de vida y verifica la integridad del registro npm.
La biblioteca sigue requiriendo actualizaciones y revisión de avisos de seguridad.

Se mantienen Zod 4, node:test, node:assert, los repositorios existentes y la conexión
de `src/lib/db.ts`. Las aprobaciones expresas del propietario prevalecen sobre la
lista histórica de tecnologías propuestas de AGENTS.md; este archivo no la modifica.

## Configuración sin conexiones

`developmentPoolConfig` recibe datos explícitos; no lee process.env, archivos de
entorno ni certificados y no construye conexiones. Solo acepta:

- Entorno development y referencia fija emdbwbiybqbotwdtlula.
- PostgreSQL/postgres en puerto 5432, conexión directa o pooler de sesión de Supabase.
- Rol zuma_app, con la referencia en el usuario del pooler cuando corresponde.
- Sin parámetros adicionales en la URL, fragmentos ni opciones TLS externas.
- CA suministrado por el futuro cargador seguro y rejectUnauthorized: true.
- search_path=zuma, sin modificar configuraciones del servidor ni del usuario Git.

No acepta roles administrativos ni fallback a DATABASE_URL. El formato PEM se comprueba,
pero eso no certifica su validez criptográfica. Esa comprobación solo estará demostrada
tras verificar un canal TLS real en el entorno autorizado; no se simula en 3.1.

`assertDevelopmentRuntimeIdentity` exige rol, base, esquema, ausencia de privilegios
elevados y canal cifrado/autorizado. En 3.2 debe recibir datos reales del mismo cliente
antes de permitir operaciones. Validar parámetros no identifica por sí solo un servidor.

`buildDevelopmentAuthOptions` comprueba que el pool inyectado coincide con las opciones
de desarrollo y no admite connectionString ni personalizaciones TLS. No crea instancia
de Better Auth ni ejecuta consultas. Solo admite orígenes locales exactos, sin comodines.
El secreto de firma debe ser aportado posteriormente por el propietario mediante un
procedimiento seguro; aquí no se genera ni configura uno. Las comprobaciones de longitud
y diversidad no prueban por sí solas la entropía de una clave.

La configuración preparada fija sesiones persistentes de ocho horas sin renovación,
sin cookieCache y con cookies HttpOnly, SameSite=Lax, Path=/ y sin Domain. Secure está
activo para HTTPS. HTTP se admite únicamente en loopback local, sin cambiar TLS de pg.
La reautenticación reciente tiene un umbral inicial de cinco minutos.

Registro público, vinculación social, cambio de correo, borrado de cuenta, recuperación
y cambio de contraseña están deshabilitados hasta las etapas autorizadas correspondientes.
El restablecimiento futuro deberá revocar las sesiones. El limitador preparado utiliza
PostgreSQL y está habilitado también en desarrollo. Aún no está operativo: faltan el
handler, pruebas reales de concurrencia y control complementario de intentos por cuenta.
No se confía en cabeceras de IP aportadas por el cliente. No hay telemetría habilitada.

## Autorización de servidor

El lector de sesión será Better Auth, nunca una cookie decodificada por nosotros ni
un objeto del formulario. El autorizador recibe ese lector y un lector del vínculo
administrativo. Rechaza sesión ausente, malformada, vencida, futura o de otro usuario,
y permisos ausentes/deshabilitados. Los errores de lectura bloquean con mensaje controlado.

La validez efectiva termina al caducar la sesión o al cumplir ocho horas desde su creación,
lo que ocurra primero. El principal retornado solo contiene los identificadores necesarios
y la fecha de autenticación; no incluye token, correo ni datos de cuenta.

`admin_identity` permite como máximo un vínculo, sin panel multiusuario. La aplicación
solo puede consultarlo. Provisión, activación y cambios de ese vínculo requieren una
operación posterior expresamente autorizada, fuera de los endpoints públicos.

Los formularios usan Zod estricto. Se normaliza el correo, nunca la contraseña. Los
costos siguen fuera de PublicProduct y de las consultas públicas existentes.

## Auditoría transaccional

`withAdministrativeTransaction` autoriza primero y utiliza withTransaction existente.
El trabajo y el INSERT de auditoría comparten el mismo cliente y un único COMMIT.
Si falla el trabajo, la auditoría o la confirmación, no se informa éxito ni se reintenta.

Solo se registran actor, entidad, identificador, operación, fecha y nombres permitidos
de campos modificados. No se admiten valores, cookies, contraseñas ni metadatos arbitrarios.
El runtime no tiene permisos UPDATE/DELETE sobre la auditoría. Esto no la vuelve inmune
a modificaciones por el propietario de PostgreSQL u otros roles privilegiados.

La integración con CatalogRepository queda pendiente: no se debe envolver aquí un método
que abre/confirma otra transacción. En una etapa posterior se extraerán las operaciones
que reciben el cliente transaccional, conservando la API y las regresiones existentes.
No se afirma atomicidad entre auditoría y métodos del catálogo todavía no integrados.
La revocación tampoco cancela matemáticamente operaciones que ya estaban en curso.

## Migración revisable

0001_catalog.sql permanece intacta. 0002_administration_auth.sql prepara cinco tablas
del esquema de Better Auth 1.7.28, admin_identity y admin_audit_events, todas en zuma.
Incluye índices, claves, restricciones y permisos acotados a las tablas nuevas.
No contiene datos, cuentas, contraseñas, cambios en otros servicios ni creación de roles.
El runtime no puede insertar usuarios/cuentas, modificar el vínculo o borrar auditoría.

Las pruebas contrastan estáticamente las columnas con getAuthTables de la biblioteca
instalada. No interpretan SQL ni demuestran su ejecución en PostgreSQL. La migración
NO se ejecutó; constraints, permisos reales e integración requieren autorización 3.2.

El fixture del Bloque 2 aún exige sus cuatro tablas y catálogo vacío. Antes de aplicar
0002 se debe versionar esa comprobación y su marcador, conservando el bloqueo de destino
y evitando eliminar el administrador o datos ajenos a cada ejecución sintética.

## Verificación y autorizaciones posteriores

Verificación local: 87 pruebas unitarias superadas (25 nuevas), seis regresiones
de Preview, ESLint, TypeScript, Prettier y compilación correctos. La primera pasada
de lint detectó dos if sin llaves en las pruebas nuevas; se corrigieron sin cambiar
reglas ni expectativas. Las unitarias se ejecutaron con red bloqueada y sin intentos
de conexión detectados. La auditoría npm de dependencias de producción informó cero
vulnerabilidades conocidas antes y después de instalar Better Auth. Eso no certifica
ausencia absoluta de vulnerabilidades; el resultado del escaneo de secretos se informa
por separado al cerrar esta etapa.

Las pruebas unitarias utilizan únicamente datos sintéticos, pools sin clientes y
ejecutores de SQL simulados. No leen archivos locales de configuración ni certificados.
No ejecutan el fixture remoto ni prueban login/logout HTTP con cuentas reales.

Antes de 3.2 se requieren: revisión/autorización del SQL y permisos en zuma-development,
cargador seguro de configuración runtime independiente del administrador, verificación
real de la conexión, provisión única y pruebas de sesiones y revocación con PostgreSQL.
La recuperación seguirá bloqueada hasta seleccionar y verificar el correo. No publicar
autenticación incompleta ni importar estos módulos en la tienda pública durante 3.1.

Referencias oficiales consultadas:

- https://github.com/better-auth/better-auth/releases/tag/v1.7.28
- https://better-auth.com/docs/adapters/postgresql
- https://better-auth.com/docs/concepts/session-management
- https://better-auth.com/docs/concepts/rate-limit
- Documentación local de Next.js 16.4.6 en node_modules/next/dist/docs.
