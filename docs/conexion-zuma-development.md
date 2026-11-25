# Conexión y pruebas de zuma-development

**Resultado actualizado:** destino emdbwbiybqbotwdtlula configurado y verificado;
migración aplicada y 17 integraciones reales superadas. Ver
[resultados-bloque-2.md](resultados-bloque-2.md). La preparación pendiente descrita
al final de este documento es el registro histórico anterior a la ejecución.

El propietario confirmó la creación y autorizó trabajar exclusivamente en el proyecto
independiente zuma-development. Esto no autoriza alterar el proyecto original ni Vercel.
Falta fijar su referencia real y configurar el acceso antes de abrir conexiones.

## Configuración local, sin compartir secretos

Se creó .env.zuma-development.local en la raíz de Zuma con valores vacíos. Ya está
excluido de Git, Prettier y Vercel. No es uno de los nombres que Next.js carga
automáticamente y no sustituye .env.local.

1. Abrir en Supabase el proyecto cuyo nombre es zuma-development. Compartir únicamente
   su URL de Dashboard, sin parámetros: https://supabase.com/dashboard/project/REFERENCIA.
   Esa referencia no es una contraseña. Se fijará en tests/integration/development-target.json.
2. En ese proyecto, abrir Connect y seleccionar Session pooler, puerto 5432. Guardar
   la URI completa exclusivamente en ZUMA_DEV_ADMIN_URL del archivo local. Usar la
   contraseña del proyecto nuevo; codificar sus caracteres especiales en la URI.
   No incluir parámetros de consulta: TLS se configura explícitamente con pg.
3. Descargar el CA de ese proyecto desde Database settings, SSL Configuration.
   Crear la carpeta local .secrets y guardar el CA como zuma-development-ca.crt.
   ZUMA_DEV_CA_FILE ya señala esa ruta. No reemplazar el certificado original.
4. Dejar ZUMA_DEV_RUNTIME_PASSWORD vacío en el primer arranque. Tras verificar el
   destino, el fixture generará una contraseña aleatoria para el rol zuma_app y la
   guardará sin mostrarla en .env.zuma-development.runtime.local, también ignorado.

No copiar contraseñas, URI completas o certificados al chat ni al repositorio.
Si ya existe zuma_app sin un esquema que reconozcamos, el fixture bloquea; no cambia
su contraseña automáticamente. No usar el pooler transaccional 6543 para esta batería.
La conexión directa específica del proyecto en 5432 también se acepta si hay IPv6.

Fuentes: [Conexiones PostgreSQL](https://supabase.com/docs/guides/database/connecting-to-postgres)
y [roles](https://supabase.com/docs/guides/database/postgres/roles).

## Verificación antes de escribir

- La referencia debe estar fijada a partir del Dashboard confirmado por el propietario.
  Una etiqueta de proyecto en un archivo no acredita por sí sola su identidad.
- Se rechaza la referencia original mediante su SHA-256, aunque tenga otra etiqueta.
- Se exige host directo específico o host oficial de pooler con usuario postgres.REFERENCIA;
  base postgres, puerto 5432, sin opciones URL que puedan alterar TLS.
- El CA debe ser un archivo local regular en la ruta prevista. pg recibe ssl.ca y
  rejectUnauthorized: true. No se degrada la validación ante un error.
- El preflight remoto es BEGIN READ ONLY y comprueba identidad de base/rol y TLS.
  El nombre visible zuma-development no se obtiene de current_database(): las bases
  de diferentes proyectos se llaman postgres. La referencia independiente del Dashboard
  y su correspondencia con el endpoint/usuario son necesarias.
- La batería nunca lee DATABASE_URL ni conecta a ella. No inicia servidores locales.

## Preparación autorizada y pruebas

La batería toma un bloqueo de sesión, verifica de nuevo el esquema y comprueba el
SHA-256 revisado de 0001_catalog.sql antes de aplicarlo en el destino nuevo. Solo crea
zuma cuando no existe. El esquema queda identificado mediante un comentario con el
propósito, referencia y huella de migración. No se crea una tabla adicional que altere
las cuatro tablas esperadas por las 17 pruebas existentes.

Se aprovisiona zuma_app separado del administrador, sin superusuario, CREATEDB,
CREATEROLE, REPLICATION, BYPASSRLS, herencia ni membresías. Solo se concede USAGE en
zuma y SELECT/INSERT/UPDATE en sus tablas; no DELETE ni DDL. Privilegios inesperados
producen bloqueo, no revocaciones indiscriminadas sobre PUBLIC o servicios Supabase.

Las 17 pruebas conservan sus comprobaciones: migración, restricciones, CRUD,
publicación, costos privados, concurrencia y rollback. Se registran únicamente los
identificadores retornados por las creaciones sintéticas para limpiar esas filas.
La limpieza usa consultas parametrizadas, hijos antes que padres y una transacción;
no ejecuta DROP ni TRUNCATE. Datos desconocidos bloquean la limpieza y se conservan.
Se cierran siempre las conexiones. El esquema y el rol permanecen para desarrollo.

En una ejecución posterior se exige el marcador conocido, las cuatro tablas y ausencia
de filas. No se eliminan datos de desarrollo para repetir las pruebas. Si una ejecución
fallida deja filas o preparación parcial, se informa y se revisa antes de corregirla.
El antiguo fixture Linux permanece como antecedente, pero ya no es importado por la batería.

Comando, solo una vez fijada y verificada la configuración:

```text
npm run test:integration
```

Las pruebas de configuración usan datos ficticios y no abren conexiones. Que pasen
no acredita todavía que la migración o las 17 integraciones hayan funcionado en Supabase.
No se incluyen estos ensayos remotos automáticamente en npm run check, CI o Vercel.

## Estado de la preparación local

La URI y el CA del proyecto nuevo todavía no están configurados; projectRef permanece
null. No se abrió conexión remota ni se aplicó la migración. La autorización del
propietario ya está recibida: falta identificar/configurar su destino, no repetirla.

- Unitarias: 56 superadas, 0 fallidas; código 0. Ocho verifican la configuración remota
  con datos ficticios y sin conexiones.
- Demostración: 6 superadas, 0 fallidas; código 0.
- Integración: 17 omitidas explícitamente por referencia pendiente, ninguna ejecutada;
  código 0 del runner no significa persistencia validada.
- ESLint, TypeScript, Prettier y compilación local: código 0, con carga automática de
  credenciales bloqueada mediante un preload temporal ajeno al código instalado.
- El primer intento de node:test encontró spawn EPERM del aislamiento. La ejecución
  autorizada con procesos habilitados superó los ocho casos; no se ocultó un fallo funcional.

La próxima ejecución real debe registrar identidad/TLS, preparación, resultados de
los 17 casos y limpieza de filas/conexiones. Si falla, no se declara completado el bloque.
