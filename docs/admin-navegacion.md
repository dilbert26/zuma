# Corrección de navegación de Zuma Admin · Next.js 16.4.6

## Causa y alcance

Con Cache Components y Partial Prefetching habilitados, Next.js valida en desarrollo
la carga inicial y las navegaciones que reutilizan layouts. El Suspense del layout
puede resolver la primera y quedar por encima del ámbito de la segunda. Por eso un
GET con HTTP 200 y una compilación correcta no demostraban navegación instantánea.

El login llama connection() para esperar una solicitud real. Las páginas privadas
también esperan la solicitud antes de leer sesión, autorización y PostgreSQL. Estas
lecturas son correctas, pero faltaba un límite de espera dentro del segmento navegado.

Se incorpora loading.tsx en cada segmento que realiza esas lecturas:

- /admin, /admin/login y /admin/clasificaciones.
- /admin/productos/nuevo y /admin/productos/[id].
- /desarrollo/catalogo y /desarrollo/producto/[slug], que tenían el mismo patrón.

Cada archivo reutiliza un componente estático y accesible, sin sesión, productos ni
costos. Next.js coloca automáticamente su Suspense dentro del layout del segmento,
envolviendo la página y su trabajo dinámico. El layout compartido puede conservar
su fallback de carga inicial; no sustituye estos límites de navegación.

No se cambia connection(), la lectura de headers, Better Auth, la autorización ni
el SQL. No se introduce use cache en páginas privadas, instant=false, force-dynamic
ni desactivación de diagnósticos. La configuración global y la demostración permanecen
intactas. La interfaz privada solo se renderiza después de la autorización de servidor.

## Pruebas de regresión

La batería HTTP anterior devolvía éxito aunque la validación de navegación avisara.
Se añadió una regresión que observa la finalización del validador real de Next.js
y detecta sus diagnósticos, además de comprobar el contenido HTTP. Sobre la versión
anterior reprodujo doce diagnósticos y falló, sin modificar el servidor manual.

Las pruebas crean una copia temporal sin configuración real y bloquean pg. Utilizan
los marcadores de pruebas existentes en Next.js 16.4.6, mediante variables exclusivas
del proceso de ensayo. Solo se guardan eventos, identificadores y rutas sintéticas;
no informes de credenciales ni cuerpos de las respuestas. Todo se elimina al terminar.

Un control negativo introduce intencionalmente el patrón incorrecto únicamente en
la copia temporal. Debe seguir generando un diagnóstico. Esto comprueba que las
pruebas no pasan por haber deshabilitado la validación.

También se verifican navegaciones RSC con el estado del router, usando la función
de la versión instalada para calcular _rsc. No se desactiva la protección de Next
contra incoherencias de cabeceras/caché. El prefetch debe contener el fallback
estático y no adelantar formularios privados. Las solicitudes sin sesión deben
continuar requiriendo autenticación.

Estos ensayos no equivalen a iniciar sesión con la cuenta del propietario. Tampoco
certifican interacción visual completa en un navegador: si el conector de navegador
no está disponible, se informa la limitación. Debe repetirse la prueba manual después
de actualizar la copia de ejecución. Actualizar Next.js requiere revisar estos
marcadores y el protocolo de las pruebas contra la nueva documentación instalada.

## Actualización segura de la copia manual

Antes de cambiarla se verifica que su manifiesto y los archivos correspondan al
commit original, que el proceso pertenezca al supervisor conocido y que el listener
sea 127.0.0.1:3001. De los archivos privados se consultan solo metadatos; no se leen
credenciales ni se reemplazan configuraciones.

Una vez verificados los ensayos, calidad, compilación y escaneo del índice, se crea
el commit local. La actualización de ejecución es aditiva: se instala primero el
componente compartido y luego los loading.tsx, extraídos del commit y verificados
contra sus objetos Git. Cada archivo se publica mediante rename de un archivo
temporal ya completo. No se sustituye código existente, el certificado ni el archivo
runtime. Next.js detecta los nuevos límites mediante HMR, sin reiniciar el supervisor.

Se verifica después el manifiesto completo, los metadatos privados, el listener,
el login y las rutas protegidas. Si la copia no coincide con el estado esperado,
se detiene la actualización y se informa; no se sobrescriben cambios desconocidos.

Tras la actualización, abrir /admin/login y realizar una recarga completa para
descartar el estado anterior del overlay. No se oculta el diagnóstico: el control
negativo de los ensayos debe seguir detectando el patrón incorrecto.

Referencias utilizadas: documentación instalada de connection, loading, Instant
Navigation e instant en node_modules/next/dist/docs, junto con los marcadores
dev-validation-events y el protocolo cache-busting-search-param de esa versión.
