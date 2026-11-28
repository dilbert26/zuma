# Zuma

Tienda y administración modular con Next.js 16, React 19, TypeScript, PostgreSQL,
Better Auth y fotografías en Supabase Storage. Moneda BOB; solicitudes como invitada
registradas antes de WhatsApp y pagos manuales verificados por el administrador.

## Desarrollo

Requiere Node.js 24.19.0 y configuración privada revisada. No instala PostgreSQL local.
El único destino de desarrollo admitido es zuma-development.

- `npm run dev`: demostración independiente, sin pedidos.
- `npm run dev:admin`: administrador local con conexión runtime limitada.
- `npm run dev:shop`: tienda y administrador locales, con contrato comercial.
- `npm run build`: compilación de producción, sin migraciones.

El origen procede de la configuración privada. No iniciar dos instancias Next en
la misma carpeta de compilación. Nunca introducir secretos en comandos, chat o Git.

## Verificación

Ejecutar `npm run test:unit`, `npm run test:preview`, `npm run test:admin:http`,
`npm run check` y `npm run build`. Las integraciones remotas requieren autorización
expresa: usan esquemas efímeros y datos sintéticos, sin la cuenta del propietario.
El correo permanece simulado hasta configurar y verificar realmente un proveedor.
Betterleaks verifica el índice Git completo con el ejecutable y SHA-256 revisados.

## Documentación

- [Flujo comercial y contratos](docs/tienda-comercial.md).
- [Aceptación como comprador y administrador](docs/aceptacion-comercial.md).
- [Datos y procedimiento del lanzamiento](docs/lanzamiento-comercial.md).
- [Correo, recuperación y permisos](docs/comunicaciones-y-recuperacion.md).
- [Producción, respaldos y recuperación](docs/operacion-produccion.md).
- [Administración local](docs/admin-desarrollo.md).

El checkout nace deshabilitado hasta configurar entrega, pago y cinco políticas
publicadas expresamente. No hay datos bancarios, contactos o textos legales ficticios
presentados como reales. Importes, reservas, pagos y cupos se verifican en el servidor.

Publicación y proveedores requieren autorización final. Un build o pruebas no
acreditan preparación para vender: faltan las verificaciones externas del destino,
correo, cuotas, respaldos/restauración y aceptación del propietario.
