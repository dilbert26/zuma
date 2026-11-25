# Modelo comercial y decisiones del bloque 1

Este documento conserva el cierre histórico del bloque 1. La continuación y sus
verificaciones pendientes se describen en [persistencia-desarrollo.md](persistencia-desarrollo.md).

## Alcance implementado

Contratos TypeScript, esquemas Zod 4, aritmética monetaria pura, proyección pública,
pruebas node:test y un archivo SQL pendiente de ejecución. No hay endpoints, consultas,
CRUD, existencias operativas, sesiones ni integración comercial habilitados.

Se conserva src/lib/db.ts íntegro. Los módulos nuevos no lo importan, no leen variables
de entorno ni certificados, no usan red y no requieren PostgreSQL para sus pruebas.
No se introduce Drizzle ni otro framework de pruebas. Zod 4.6.7 se declara directamente;
la copia transitiva de ESLint no constituye el contrato de dependencias de la aplicación.
El propietario aprobó expresamente Zod 4 y node:test para este bloque. No se modifica
AGENTS.md: la autorización de esta etapa resuelve su requisito de aprobación previa.

## Entidades iniciales

| Entidad   | Definición y restricciones                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Marca     | UUID, nombre y slug único; no posee precios ni stock                                                                            |
| Categoría | UUID, nombre y slug único; clasificación plana inicial                                                                          |
| Producto  | UUID, nombre, slug único, descripción, categoría obligatoria, marca opcional, estado, destacado y referencia de foto compartida |
| Variante  | UUID, producto, SKU global único, etiqueta, costo privado, precio normal, modalidad y activación                                |

Un producto puede estar en borrador sin variantes/foto. Publicarlo requiere foto
y al menos una variante activa; el agregado valida referencias y evita IDs/SKUs
duplicados. Los IDs son UUID normalizados a minúsculas. SKU se recorta y normaliza
a mayúsculas; admite segmentos alfanuméricos separados por guion, punto o guion bajo.
Slugs ASCII en minúsculas, con guiones simples. Nombres se recortan y no admiten
caracteres de control/formato. No se infiere la marca desde el nombre del producto.

Un producto tiene una categoría en esta versión. La clasificación jerárquica o
múltiple no está requerida ni implementada. Marca opcional permite accesorios sin
marca definida. Dos nombres pueden coincidir; el identificador de ruta único es el slug.

Modalidades por variante: stock u on_request (por encargo). No se cambia una por otra
automáticamente. Inventario físico/reservado/disponible vivirá en su módulo por variante;
no se introduce un campo stock editable que ignore movimientos y reservas.

El DTO actual describe el catálogo, no una cotización ni autorización de compra:
no declara disponibilidad, existencias o comprabilidad sin consultar inventario.

## Información pública y administrativa

El agregado administrativo contiene acquisitionCostCents. Es privado y no se pasa a
componentes cliente. toPublicProduct valida ese agregado y construye un objeto nuevo
mediante lista explícita de campos, nunca mediante propagación del objeto privado.
Devuelve null para borradores/desactivados y elimina variantes inactivas.

PublicProduct contiene moneda BOB, precio normal como cadena de centavos, etiquetas,
modalidad y datos comerciales del producto/marca/categoría/foto; no costos.
El precio efectivo y su oferta se incorporarán cuando exista el motor de promociones.

Esta proyección probada no demuestra la seguridad de futuras rutas todavía inexistentes.
Los repositorios públicos deberán seleccionar columnas mínimas, evitar SELECT * y
comprobar autorización donde corresponda. No necesitan cargar costos solo para eliminarlos.
Validar entradas no sustituye autenticar, autorizar ni parametrizar SQL.

## Dinero exacto

- Moneda única BOB. Representación interna bigint en centavos; nunca float monetario.
- Transporte JSON y límites de repositorios: cadenas enteras canónicas, por ejemplo
  1999 representa Bs 19.99. No serializar bigint directamente en JSON.
- Entrada decimal explícita en bolivianos con punto y hasta dos decimales; se rechazan
  coma, signos, exponentes, ceros iniciales y espacios. No hay coerción desde Number.
- Límite técnico: 999999999999 centavos (Bs 9999999999.99), tanto por importe como
  por total. SQL bigint permite almacenarlo; las operaciones intermedias son exactas.
- Costo >= 0 y precio normal > 0. No se impone vender siempre por encima del costo:
  esa regla comercial no fue solicitada.
- Cantidad entera positiva hasta 2147483647, compatible con integer PostgreSQL.
  No es un límite promocional ni una afirmación de existencias.
- Porcentajes enteros en puntos básicos: 100 = 1 %, 1500 = 15 %, rango 0..10000.
- Redondear el precio final unitario al centavo más cercano, con empate hacia arriba;
  después multiplicar por unidades. No redondear primero el descuento y restarlo.
- Sumas/totales que excedan el límite fallan; no se recortan ni saturan silenciosamente.
- La función porcentual es aritmética base, no un motor de campañas ni prueba de
  elegibilidad, vigencia, cupo o compatibilidad. Esas reglas siguen pendientes.

No se cambia el target ES2017: el código usa constructores BigInt, sin literales bigint.
El runtime real aprobado es Node 24.19.0. Los importes se verificarán también en servidor
cuando existan rutas; los datos del navegador no serán autoridad monetaria.

## Referencias de fotografías

primaryImage guarda URL HTTPS estable y texto alternativo; no se incluye en cada variante.
Se rechazan credenciales, parámetros, fragmentos, espacios y esquemas no HTTPS.
La URL no se descarga ni se comprueba como imagen en este bloque. No hay allowlist de
proveedor, protección SSRF de un futuro descargador, decodificación, optimización ni
almacenamiento implementados. Antes de permitir cargas/descargas se necesita elegir
proveedor, validar bytes/tamaño, restringir destinos y revisar persistencia/recuperación.

## Migración preparada, no ejecutada

Archivo: src/db/migrations/0001_catalog.sql. Crea únicamente zuma.brands, categories,
products y product_variants dentro de un nuevo esquema zuma. Usa UUID suministrados
por la aplicación, claves foráneas, CHECK, UNIQUE e índices básicos. No necesita
extensiones para generar IDs ni instala usuarios, datos semilla o credenciales.

CREATE SCHEMA zuma falla si existe: no se usa IF NOT EXISTS para ocultar diferencias.
No es una migración automática para una base remota desconocida. Antes de aplicarla:

1. Autorizar y preparar una base nueva aislada con datos sintéticos.
2. Identificar versión PostgreSQL y revisar SQL/permisos y posibles objetos existentes.
3. Ejecutar con un rol de migraciones separado, nunca el backend zuma_app.
4. Probar éxito y rollback, restricciones, privilegios y migraciones repetidas.
5. Definir el registro/checksum de migraciones y permisos mínimos runtime en el bloque 2.

El archivo no concede privilegios al backend ni modifica roles existentes. Excluye
acceso público al esquema; no habilita accesos administrativos desde la web.
No incluye rollback destructivo. Las fechas de creación usan timestamptz y reloj de
PostgreSQL; las futuras modificaciones/historial necesitarán campos propios según módulo.

Límites conocidos: SQL verifica foto al publicar pero no exige una variante activa
mediante trigger entre tablas. La comprobación existe en el agregado; el servicio
transaccional futuro deberá mantenerla también cuando cambien variantes. La validación
SQL de URL es básica; la de aplicación es más estricta. No hay prueba SQL ejecutada,
ni se presume equivalencia completa entre expresiones Unicode de Zod y PostgreSQL.

## Pruebas y verificaciones

npm run test:unit ejecuta únicamente tests/unit/money.test.mjs y catalog.test.mjs,
con node:test y node:assert. Son datos ficticios sin red, base de datos ni repositorios
Git de ensayo. No ejecuta las baterías de seguridad ni el escáner real.

allowImportingTsExtensions permite imports relativos explícitos .ts con noEmit;
Node ejecuta los módulos reales mediante su soporte de borrado de tipos. No hay
cargador adicional, alias runtime ni copia de la implementación para las pruebas.
Typecheck sigue siendo obligatorio: Node no verifica tipos ni aplica tsconfig.
Node puede emitir MODULE_TYPELESS_PACKAGE_JSON al detectar ESM en archivos .ts de
un paquete sin type: module. Es un aviso de detección/rendimiento, no un test omitido;
no se cambia globalmente el modo de módulos del proyecto ni se oculta el aviso.

La actualización offline de npm encontró un artefacto opcional de Tailwind ausente
de la caché. Como Zod ya estaba instalado, el bloqueo se ajusta mínimamente: declaración
raíz y eliminación de dev en su registro. Se conservan versión, URL e integridad
existentes de Zod y todos los demás paquetes; no se descargaron artefactos adicionales.
Una instalación limpia desde el bloqueo no se acredita como probada en esta etapa.

Pruebas actuales: representación/redondeo/límites de dinero, entradas inválidas,
normalización y referencias de catálogo, publicación, variantes y exclusión de costos.
Pendientes: PostgreSQL real aislado, repositorios, restricciones SQL, HTTP, permisos,
concurrencia, imágenes, navegación móvil y flujos completos.

Para typegen se debe impedir explícitamente la carga de archivos de entorno durante
estas verificaciones. No ejecutar build contra configuraciones reales: importar db.ts
requiere configuración y lectura del CA. No declarar verificaciones omitidas como aprobadas.

Resultado local del bloque (Windows, Node 24.19.0):

| Comprobación         | Resultado                                                                            |
| -------------------- | ------------------------------------------------------------------------------------ |
| npm run test:unit    | 17 pruebas superadas, ninguna fallida/omitida; código 0                              |
| npm run lint         | Cero advertencias; código 0 después de corregir dos variables sin uso de las pruebas |
| npm run typecheck    | Tipos de rutas y TypeScript correctos; código 0                                      |
| npm run format:check | Formato correcto; código 0                                                           |
| npm run check        | Cadena completa correcta; código 0                                                   |
| npm run build        | Compilación local de la aplicación actual correcta; código 0                         |

Los comandos Next se ejecutaron con carga de .env anulada en un preload temporal,
lecturas de archivos sensibles bloqueadas, sin credenciales heredadas y telemetría
desactivada. No se modificó código de Next ni el entorno permanente. Esta compilación
no prueba una conexión PostgreSQL, una migración ni funcionalidades aún inexistentes.
El aviso de módulos de Node y el fallo del intento npm offline se conservan documentados.

## Cierre de alcance

La especificación funcional conserva las fases 1, 2 y 3. Solo este bloque está autorizado.
El bloque siguiente propuesto es preparar/verificar persistencia aislada y repositorios,
con aprobación expresa para instalar/preparar herramientas y ejecutar SQL únicamente
en esa base de prueba. No implica acceso a producción ni alteración de db.ts/TLS.
