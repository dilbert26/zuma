# Vista visual y PostgreSQL remoto

**Actualización:** la demostración se publicó, con autorización expresa, en
https://zumas.vercel.app/ mediante el despliegue dpl_F5h8WuQ66GpJwu5eoZCToKq33jVX.
Este documento conserva el diagnóstico y las propuestas de aquella etapa. El plan
remoto vigente está en [bloque-2-remoto.md](bloque-2-remoto.md) y sustituye la preferencia
anterior por una segunda base dentro del proyecto existente.

## Cambio de alcance aprobado

Se suspende la propuesta de instalar PostgreSQL/Docker localmente. Se conservan los
bloques 1 y 2 y sus 17 pruebas de integración pendientes. Se permite únicamente un
diagnóstico PostgreSQL remoto de lectura y una interfaz de demostración publicable
como Preview en Vercel. No se habilitan ventas, migraciones remotas, roles ni permisos.

## Diagnóstico realizado sin revelar credenciales

Se identificaron .env.local (DATABASE_URL) y el CA público referenciado por db.ts.
Se utilizaron exclusivamente dentro del proceso; no se imprimió ni copió la URL,
contraseña, contenido del certificado o tokens. No se modificaron esos archivos.

- Endpoint configurado: pooler de Supabase, puerto 6543; huella del hostname 5952f3ffb454a316.
- PostgreSQL 17.12; base postgres; usuario runtime zuma_app.
- transaction_read_only confirmado on dentro de BEGIN READ ONLY; cierre con ROLLBACK.
- TLS del cliente cifrado y autorizado con el CA existente y rejectUnauthorized: true.
- pg_stat_ssl informó ssl=false para el tramo interno observado por PostgreSQL.
  El endpoint es un pooler: ese dato no debe confundirse con TLS del cliente, que
  sí se comprobó. No se verificó el cifrado de cada salto interno del proveedor.
- current_schema era public. El esquema previsto zuma existe, con USAGE para el
  runtime pero sin CREATE y sin tablas/relaciones comerciales.
- El rol no es superusuario ni puede crear bases o roles.
- Existen esquemas auth, realtime, storage, vault, extensions y graphql, entre otros;
  algunos tienen estimaciones de registros. Son infraestructura a conservar.
- Se consultaron catálogos y estimaciones, no contenidos de tablas comerciales.
  Las estimaciones no son conteos exactos ni acreditan que otras tablas estén vacías.

No se ejecutó DDL, DML, migraciones, asignación de permisos ni pruebas destructivas.
El panel web observado identifica la rama principal como PRODUCTION: tratar ese
entorno como protegido aunque el esquema zuma todavía esté vacío.

## Propuesta específica de aislamiento remoto — pendiente de aprobación

La opción preferida usando solo PostgreSQL es una base nueva zuma_dev en el servidor
existente, sin copiar tablas ni datos de postgres. Supabase documenta las bases
adicionales mediante clientes SQL; no aparecen en su Dashboard y no reciben su
integración de Auth/REST/Storage, servicios que Zuma no utilizará.

Antes de ejecutar operaciones administrativas:

1. El propietario aprueba expresamente destino, roles y permisos. Identificar la
   cuenta administrativa apropiada sin reutilizar el usuario runtime ni exponer secretos.
2. Revisar CONNECT, privilegios PUBLIC y pertenencias de roles. PostgreSQL suma permisos:
   un rol nuevo no queda completamente aislado solo por usar otro nombre de base.
   No modificar ACL de postgres ni servicios existentes sin otra autorización concreta.
3. Crear una base vacía zuma_dev, con zuma_dev_migrator como propietario/migrador y
   zuma_app_dev como runtime. Ambos sin superusuario, CREATEDB ni CREATEROLE; el runtime
   además sin DDL ni pertenencia al rol propietario. Son nombres propuestos, pendientes
   de aprobación y de comprobar que no existen ni afectan usuarios actuales.
   Las credenciales serían nuevas, separadas y gestionadas sin mostrarlas.
4. Verificar conectividad TLS de esos usuarios a la nueva base y acceso efectivo
   mínimo. Si la ruta por pooler no admite la configuración prevista, detenerse y
   revisar una conexión directa/sesión autorizada; no debilitar TLS.
5. Mantener el esquema de aplicación zuma dentro de esa base nueva. Crear su registro
   de migraciones/checksums y aplicar 0001 solo después de verificar que está vacía
   y es el destino de desarrollo autorizado.
6. Preparar un destino desechable específico para las 17 pruebas y adaptar el fixture
   remoto con guardas de identidad/propósito. El fixture actual no acepta URLs y no
   debe apuntarse a postgres por sustitución automática de DATABASE_URL.
7. Probar restricciones, permisos, rollback, CRUD y concurrencia con datos sintéticos;
   no borrar datos reales ni reutilizar credenciales de producción en la demostración.

Compartir servidor no separa recursos de cómputo ni garantiza aislamiento total de
disponibilidad. Si no pueden asegurarse los permisos sin alterar producción, elegir
un proyecto PostgreSQL separado en Supabase, previa revisión/aprobación de costes.
Branching también requiere revisar plan y costes; no se activa ni se fusiona una rama
de base de datos automáticamente. No se usa SDK de Supabase.

Fuente oficial sobre bases adicionales:
https://supabase.com/kb/troubleshooting/manually-created-databases-are-not-visible-in-the-supabase-dashboard-4415aa

## Interfaz implementada

- /: identidad Zuma, banner ilustrado, ejemplos de ofertas, colección y experiencia futura.
- /catalogo: cuatro conceptos ficticios, filtros y búsqueda en memoria.
- /producto/[slug]: detalles y presentaciones seleccionables de muestra.
- /solicitud: muestra la selección conocida por URL o un estado vacío; no registra nada.
- Página no encontrada personalizada.

Datos exclusivos en src/config/demo-catalog.ts; no repositorios ni conexión PostgreSQL
en estas vistas. Nombres, precios, promociones e ilustraciones son demostrativos.
Los SVG son originales, locales, sin dependencias ni recursos remotos, unos 13 KiB
en total. No son fotografías de productos reales ni acreditan inventario.

No hay formularios de datos personales, endpoints de pedido, server actions de compra,
pasarela de pago, reserva, envío de correo ni enlace WhatsApp operativo. La selección
no es un carrito persistente ni una solicitud comercial. Los importes de la URL se
ignoran: se muestra solo el precio del ejemplo conocido. La página tiene noindex.

## Publicación de Preview

No se necesita DATABASE_URL ni ningún secreto para esta interfaz. No se copian valores
de producción al navegador, a variables NEXT_PUBLIC ni a un entorno de demostración.
.vercelignore excluye archivos de entorno, certificados, claves, configuración privada,
dependencias locales y documentación/pruebas del paquete de despliegue por CLI.

No existe vinculación .vercel local ni CLI/token Vercel en el entorno consultado.
Hay indicio de una pestaña web de Deployments del proyecto zumas, pero no se verificó
su vinculación/configuración. La integración Vercel disponible todavía no está conectada.
Conectar la cuenta es el paso pendiente antes de publicar; no se inventan acceso ni URL.

Cuando el acceso esté confirmado:

1. Verificar cuenta, proyecto y repositorio; no crear otro proyecto por defecto.
2. Revisar Node/build/configuración y variables por nombre, sin imprimir valores.
   La compilación visual debe poder hacerse sin credenciales PostgreSQL.
3. Desplegar los archivos locales revisados como Preview, nunca Production ni promote.
   Un redeploy de un commit remoto antiguo no incorpora estos archivos sin confirmar.
4. Verificar estado READY, HTTPS, rutas, recursos y aviso de demostración en la URL
   real devuelta por Vercel. No hacer push ni cambiar la versión de producción.

No se ha realizado despliegue en esta etapa ni existe una URL nueva acreditada.

## Verificación y límites

- Resultados locales: 42 unitarias existentes, 6 de la demostración y 7 HTTP
  superadas, sin fallos. Las 17 de integración PostgreSQL permanecen omitidas.
- ESLint, TypeScript, Prettier, la cadena check y la compilación de producción
  finalizaron con código 0. Esto no acredita aún un despliegue en Vercel.
- Unitarias de negocio/repo: mantener npm run test:unit.
- Demostración: npm run test:preview valida muestras, selección, importes, SVG y UTF-8.
- HTTP: iniciar una compilación local y ejecutar test:preview:http con
  ZUMA_PREVIEW_BASE_URL solo en el proceso; se comprueban 7 casos mediante GET.
- Lint, tipos y compilación se ejecutan sin cargar .env, mediante protección temporal.
- La lectura accesible del inicio se revisó en Chrome. La captura devolvió una ventana
  distinta y el control del navegador resultó inestable; no se acredita una captura
  visual ni una validación interactiva completa en celular. Revisar esto al publicar.
- Los avisos ESM de Node se conservan. Las 17 pruebas PostgreSQL no se sustituyen por
  mocks ni por este diagnóstico de lectura.

Pendientes de una tienda operativa: validar persistencia aislada y sus pruebas,
autenticación, catálogo real, imágenes persistentes, inventario, promociones,
carrito/pedidos idempotentes, políticas publicadas, consentimiento y notificaciones.
