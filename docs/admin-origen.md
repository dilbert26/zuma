# Origen de solicitudes administrativas · Next.js 16.4.6

## Causa y comprobación

NextRequest utiliza NextURL, que normaliza los hosts de loopback a localhost.
El navegador conserva su Origin y Host originales. Comparar únicamente la URL
interna con http://127.0.0.1:3001 rechazaba solicitudes legítimas antes de que
Better Auth recibiera el formulario.

assertSameOrigin sigue exigiendo igualdad exacta del encabezado Origin con el
origen configurado. Además, exige Host exacto contra la autoridad configurada.
No utiliza Forwarded ni X-Forwarded-Host para suplir esas comprobaciones.

La representación interna localhost solo se admite cuando el host configurado
es exactamente 127.0.0.1, con el mismo protocolo y puerto. Esta representación
por sí sola nunca autoriza una solicitud. No se permite Origin localhost cuando
el origen configurado es numérico, ni Host localhost como sustituto de ese Host.
Tampoco se habilitan otros hosts de loopback ni IPv6 por esta compatibilidad.

Se mantiene el rechazo de solicitudes cross-site, cuerpos distintos de JSON,
autoridades discordantes y credenciales en la URL. No se desactiva ni modifica
la protección CSRF de Better Auth. La validación de origen no sustituye las
comprobaciones de sesión, identidad administrativa ni autorización del servidor.

## Endpoints y pruebas

La comprobación es compartida por login, cierre de sesión, revocación de todas
las sesiones y escritura del catálogo, incluidas marcas y categorías.

Las pruebas unitarias construyen NextRequest real con la versión instalada.
Comprueban la normalización, el login con Better Auth y persistencia en memoria,
y el rechazo previo al motor o la persistencia de orígenes externos, alias,
puertos, esquemas, hosts múltiples o ausentes y cabeceras de proxy manipuladas.
No usan cuentas ni conexiones reales.

Las pruebas HTTP crean un adaptador únicamente en la copia temporal de ensayo.
Este llama al manejador de autenticación real, con dependencias que fallan si
se invocan. Un formulario vacío autorizado debe alcanzar la validación y devolver
400; los orígenes no autorizados deben devolver 403. Ninguno debe emitir cookies.
El adaptador no forma parte de las rutas de Zuma y no inicializa el runtime remoto.
Las regresiones de navegación y autorización siguen ejecutándose con PostgreSQL
y la lectura de archivos privados bloqueados.

Tras incorporar la corrección a la copia manual, se repite la petición vacía
contra su API real, sin cookies ni credenciales. El resultado esperado es 400
con el mensaje de validación, en lugar del rechazo 403 por normalización.
Esto no demuestra que el login del propietario funcione de extremo a extremo:
esa comprobación sigue correspondiendo a su prueba manual privada.

Al actualizar Next.js deben revisarse estas pruebas contra la implementación y
documentación instaladas. No convertir esta compatibilidad específica en una
lista general de alias de origen ni confiar indiscriminadamente en proxies.
