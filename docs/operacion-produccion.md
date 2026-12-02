# Preparación de lanzamiento y recuperación

La decisión vigente de país, pagos, envíos cotizados y activación se concreta en
[`lanzamiento-bolivia.md`](lanzamiento-bolivia.md). Su lista de datos y bloqueos prevalece
sobre ejemplos anteriores de métodos de pago o entregas.

Esta guía no autoriza publicaciones, contratación de servicios ni cambios en el
proyecto original de Supabase. La demostración actual de Vercel se conserva hasta
la aceptación final del propietario.

## Requisitos externos por verificar

1. Destino PostgreSQL productivo expresamente autorizado y separado de desarrollo.
   No reutilizar las credenciales, sesiones o cuenta de pruebas. La configuración
   actual rechaza el proyecto original protegido y zuma-development como destinos
   productivos. Hace falta revisar el destino antes de preparar su estructura.
2. Dominio HTTPS, secreto de sesión independiente, CA del destino, usuario zuma_app
   limitado y TLS comprobado en ambos tramos. Las variables privadas se configuran
   en el servidor, sin prefijo NEXT_PUBLIC ni valores en documentación o comandos.
3. Bucket exclusivo, límites, cuotas y clave privada de Storage. No activar
   escrituras públicas ni entregar claves privilegiadas al navegador.
4. Proveedor de correo, dominio remitente verificado y destino del administrador.
   No se considera entregado un correo porque exista una fila en la cola. Sin
   proveedor no se pueden certificar notificaciones ni recuperación por correo.
5. Nombre/contacto comercial, WhatsApp, condiciones reales de entrega y pago y
   revisión de las cinco políticas. No publicar ejemplos como condiciones reales.

## Alojamiento y límites

El plan Hobby de Vercel se limita a usos personales no comerciales. Antes de operar
la tienda, el propietario debe comprobar un plan que permita el uso comercial y
aprobar sus costos. No se ha consultado ni modificado la facturación de su cuenta.
Fuente: [planes Hobby de Vercel](https://vercel.com/docs/plans/hobby).

El límite habitual de cuerpo de petición de Vercel Functions es 4,5 MB. La opción
reciente de 20 MiB está en beta y exige memoria Performance de 4 GB; no se activa
automáticamente ni se presupone disponible. La interfaz y el servidor limitan las
subidas productivas a 4 MB; desarrollo conserva 5 MB y Storage mantiene su límite
de 5 MB. Debe probarse el límite efectivo en Preview antes del lanzamiento. No elevar
cuotas ni habilitar prestaciones de pago para resolverlo sin aprobación.
Fuentes: [límites de Functions](https://vercel.com/docs/functions/limitations) y
[anuncio oficial del límite ampliado](https://vercel.com/changelog/vercel-functions-now-support-request-bodies-up-to-20mib).

El pool de producción utiliza conexiones de ejecución limitadas y verificadas.
Su presupuesto debe contrastarse con la cuota efectiva de conexiones del proyecto
y con la concurrencia de Functions. Un ensayo local no certifica capacidad de carga
en Vercel. La limitación de solicitudes utiliza la IP establecida por Vercel, no
cabeceras arbitrarias de un proxy externo. Fuente:
[cabeceras de Vercel](https://vercel.com/docs/headers/request-headers).

## Respaldos

El requisito aprobado es respaldo diario con 30 días de retención y restauraciones
periódicas comprobadas. El plan Free de Supabase no acredita por sí mismo ese
requisito; la documentación recomienda exportaciones externas. Los respaldos de
PostgreSQL tampoco incluyen los archivos de Storage. Fuente:
[respaldos oficiales de Supabase](https://supabase.com/docs/guides/platform/backups).

Antes de aceptar pedidos reales:

- Acordar responsable, horario, almacenamiento externo cifrado y retención de 30 días.
- Respaldar esquema/datos y objetos de fotografías con un manifiesto de integridad.
- Guardar credenciales de recuperación por un canal privado independiente del respaldo.
- Restaurar una copia en un destino aislado y comprobar pedidos, pagos, reservas y
  fotografías. Nunca restaurar pruebas sobre el sitio o base originales.
- Registrar fecha, duración, integridad, pérdidas máximas aceptadas y responsable del ensayo.

No se ha instalado un servidor local, programado respaldos ni afirmado una restauración
que no se haya ejecutado. La elección del almacenamiento externo y sus credenciales
requieren intervención del propietario.

## Candidato y publicación

1. Fijar un commit local sin cambios pendientes y ejecutar pruebas pertinentes,
   controles estáticos, compilación comercial y Betterleaks sobre su índice.
2. Verificar migraciones y permisos en el destino autorizado, con respaldo y una
   ventana sin actividad incompatible. No usar el ejecutor de desarrollo en producción.
3. Configurar variables privadas del destino, sin copiar archivos .env de desarrollo.
4. Publicar primero Preview, únicamente tras autorización, sin reemplazar producción.
5. Comprobar rutas públicas, login, logout efectivo, cookies Secure, fotografías,
   carrito, registro idempotente, pedidos administrativos e inventario con datos de
   aceptación claramente sintéticos y una limpieza verificable.
6. Probar celular y escritorio, fallos de conexión, doble pulsación y dos confirmaciones
   simultáneas por la última unidad.
7. Aprobar expresamente la aceptación comercial, costos, respaldos y textos legales.
   Solo entonces autorizar producción y, posteriormente, indexación pública.

`/api/health` informa disponibilidad sin mostrar configuración, cuentas ni errores
internos. No reemplaza la aceptación comercial ni prueba por sí solo Storage o correo.

## Ante incidentes

Deshabilitar nuevas solicitudes mediante configuración autorizada antes de modificar
inventario o pedidos. Conservar referencias de operaciones inciertas y consultar su
estado; no generar operaciones nuevas para compensar una respuesta perdida. No borrar
historial de pagos o movimientos. En un COMMIT incierto, verificar por una conexión
independiente antes de considerar cualquier reintento.

Una reversión de código debe conservar compatibilidad con el contrato de datos activo.
Las migraciones aditivas no se revierten borrando tablas con información comercial.
Mantener copias anteriores de código y configuración privada, sin publicarlas ni
mezclar secretos entre entornos.
