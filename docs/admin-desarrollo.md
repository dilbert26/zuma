# Zuma Admin: primera entrega local

## Alcance y separación de entornos

La administración y el catálogo conectado se activan exclusivamente con
`npm run dev:admin`, en modo development, sin VERCEL y con destino fijado a
`emdbwbiybqbotwdtlula`. La demostración de `/`, `/catalogo`, `/producto/[slug]` y
`/solicitud` conserva sus archivos y productos ficticios. No se publica esta entrega.

No se aplican migraciones ni permisos. Se utilizan las once tablas existentes,
el marcador de versión 2 y únicamente el usuario limitado `zuma_app`.
Antes de cada solicitud con acceso a datos se comprueban identidad, marcador y
TLS 1.3 en ambos tramos. No hay conexión de respaldo ni acceso a DATABASE_URL.

## Configuración privada local

Requisitos: Node.js 24.19.0, Git, dependencias ya instaladas, Better Auth 1.7.28,
el certificado existente `.secrets/zuma-development-ca.crt` y la contraseña runtime
de desarrollo ya guardada en `.env.zuma-development.runtime.local`.

La preparación requiere autorización del propietario. La herramienta offline:

```text
npm run admin:configure-development -- HOST_OFICIAL_DEL_POOLER_DE_DESARROLLO
```

El argumento es solamente el hostname público del Session pooler de desarrollo,
sin protocolo, usuario ni contraseña. También admite el endpoint directo del
proyecto autorizado si existe conectividad IPv6. Nunca pasar una URL con credenciales.

Esta herramienta no conecta, no lee credenciales administrativas ni cambia la
contraseña existente. Crea, sin sobrescribir, `.env.zuma-admin.local`, ignorado por
Git, con URL runtime limitada y clave de firma aleatoria. No imprime sus valores.
En Windows el modo 0600 no sustituye la revisión de las ACL de la carpeta del usuario.
No copiar este archivo a Vercel, al chat, a informes ni a otros proyectos.

El archivo contiene exclusivamente estas cuatro claves:

- ZUMA_DEV_PROJECT_REF: referencia de desarrollo fijada.
- ZUMA_DEV_RUNTIME_URL: URI del rol zuma_app, puerto 5432, base postgres, sin parámetros.
- ZUMA_DEV_AUTH_ORIGIN: http://127.0.0.1:3000.
- ZUMA_DEV_AUTH_SECRET: clave independiente para firmar cookies, mínimo 32 caracteres.

También puede prepararlo el propietario en un editor privado, sin mostrarlo al agente.
Nunca reutilizar la URL administrativa o la contraseña del administrador de la tienda.
Cambiar la clave invalida las cookies existentes; su rotación debe ser deliberada.

`npm run dev:admin` carga únicamente ese archivo y bloquea la carga automática de
archivos .env por Next.js. Usa loopback, no escucha en todas las interfaces. No pasar
credenciales como argumentos ni instalar la configuración de manera global.
No utilizar `npm run dev` para probar esta integración.

## Recorrido manual del propietario

Las siguientes acciones escriben sesiones y datos de catálogo en desarrollo. El
propietario debe realizarlas con su cuenta; no son pruebas remotas ya ejecutadas
por el agente.

1. Ejecutar `npm run dev:admin` y abrir http://127.0.0.1:3000/admin/login.
2. Introducir personalmente el correo y contraseña existentes. No compartirlos.
3. En «Marcas y categorías», crear una categoría y, opcionalmente, una marca.
4. Crear un producto con nombre, slug, presentación, SKU único y precio en Bs.
   El costo es administrativo. Para importes usar punto decimal y hasta dos decimales.
5. Guardar como borrador. Verificar que no aparece en `/desarrollo/catalogo`.
6. Añadir una referencia HTTPS de una imagen propia ya almacenada y texto alternativo.
   Mantener una presentación activa, marca/categoría activas y seleccionar «Publicado».
7. Guardar y abrir `/desarrollo/catalogo` o el enlace individual de desarrollo.
   Confirmar nombre, presentación y precio; el costo no debe aparecer en HTML, RSC ni JSON públicos.
8. Editar el precio, añadir una presentación y desactivar otra. La operación debe
   guardar todo con auditoría o revertirse por completo. No se borran variantes.
9. Volver a borrador/desactivar y comprobar que desaparece de la vista pública.
10. Cerrar sesión y volver a cargar una ruta administrativa. Debe pedir login.
    El servidor elimina la sesión y comprueba su ausencia, además de invalidar la cookie.
11. Probar «Cerrar todas las sesiones» con una autenticación de menos de cinco minutos.

Para guardar precios o publicar se exige autenticación reciente (cinco minutos).
Si vence, iniciar sesión en otra pestaña del mismo origen, volver al formulario y
guardar. No es necesario perder los datos editados. Las sesiones expiran como
máximo a las ocho horas y no se renuevan ni se aceptan desde una caché de cookies.

## Seguridad implementada

- Registro público y recuperación/cambios de identidad siguen deshabilitados.
- Solo tres operaciones de autenticación expuestas: login, logout y revocar todas.
- Better Auth verifica contraseña; no hay criptografía propia de contraseñas.
- Cookie HttpOnly/SameSite=Lax. HTTP solo en loopback de desarrollo; una futura
  activación remota exigirá HTTPS, cookies Secure y revisión independiente.
- Better Auth limita login a cinco intentos por minuto, mediante PostgreSQL.
  Sin confiar en cabeceras IP externas se utiliza un bucket compartido por ruta;
  es adecuado para un administrador local, no una política de producción multiusuario.
- Mutaciones solo POST/JSON con Origin exacto, límites de entrada y validación Zod.
- Cada página administrativa y cada mutación verifica sesión y vínculo habilitado.
- Escrituras con consultas parametrizadas, bloqueo del agregado y autorización
  comprobada de nuevo dentro de la transacción. Auditoría y cambios comparten COMMIT.
- La auditoría guarda actor, entidad, operación y nombres de campos; nunca sus valores.
- Las respuestas públicas usan SQL y contratos explícitos sin costos privados.
- Sin informes de errores originales, tokens en JSON ni credenciales en almacenamiento web.

## Fotografías e inventario: límites expresos

No existe integración de almacenamiento ni subida de archivos. Se guardan referencias
HTTPS estables sin credenciales ni parámetros. La imagen se solicita directamente
desde el navegador, sin optimizador/proxy del servidor y sin Referer. Esto no valida
el contenido, tamaño, licencia ni disponibilidad de un archivo externo. Usar solo
un alojamiento público propio o autorizado; el hostname y acceso del cliente siguen
siendo visibles para ese alojamiento. Una subida real requiere seleccionar proveedor,
validación de archivos, límites, permisos y autorización de recursos/credenciales.

El esquema actual no contiene existencias físicas, reservadas ni movimientos. La
modalidad stock no demuestra disponibilidad. El panel no inventa cantidades ni modifica
inventario. El catálogo muestra las variantes activas de productos publicados conforme
al modelo existente, indicando que el stock no está verificado. No habilita compras,
pedidos ni reservas. El módulo de inventario requiere una migración nueva aprobada.

Taxonomías y catálogo público muestran hasta cien registros, con aviso visible.
El listado administrativo pagina veinte productos y busca nombre, marca o SKU.
Un agregado admite hasta mil variantes, con límite HTTP de 512000 bytes; una entrada
que exceda el límite se rechaza completa y no se guarda parcialmente.

## Verificaciones y pendientes

`npm run test:unit` prueba el motor real Better Auth con adaptador en memoria y las
transacciones con clientes simulados, sin PostgreSQL. Las pruebas no demuestran el
comportamiento real de los permisos SQL ni sustituyen las pruebas remotas autorizadas.
`npm run test:preview`, `npm run check` y `npm run build` conservan la demostración.
Antes de un commit se analiza el índice completo con Betterleaks 1.10.1 verificado.

Pendientes: autorización de pruebas remotas sintéticas (login/logout real, CRUD,
rollback y concurrencia), prueba manual del propietario, inventario, almacenamiento
de imágenes y auditoría de seguridad de autenticación. La tabla actual de auditoría
solo admite eventos del catálogo; no se amplía ni se finge persistencia de eventos
de login. Recuperación de contraseña, notificaciones y producción no están habilitadas.

Ninguna prueba afirma cobertura absoluta de seguridad ni habilita publicación automática.

### Resultado local de esta entrega (Windows)

- 226 pruebas unitarias: superadas; incluyen el motor Better Auth real con memoria,
  clientes SQL simulados y lectura de configuración exclusivamente sintética.
- 6 pruebas de Preview: superadas.
- 5 pruebas HTTP de Next.js: superadas en copia temporal, sin archivos privados y
  con pg bloqueado. Se comprueba también la limpieza del servidor y sus descendientes.
- ESLint, TypeScript, Prettier, check y compilación: código 0 sin cargar credenciales.
- No se han ejecutado login, CRUD ni pruebas de escritura contra Supabase en esta
  entrega. No se ha repetido la validación en Linux para estos componentes nuevos.

El escaneo del índice y la verificación de la selección exacta se realizan antes del
commit y se informan por separado. Que estas pruebas pasen no certifica la operación
remota ni la seguridad absoluta de la aplicación.
