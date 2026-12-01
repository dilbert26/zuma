# Prioridad fotográfica del catálogo de desarrollo

No publica productos, aprueba importes ni modifica fotografías o datos comerciales.
El checkout comercial continúa deshabilitado; se conserva la demostración local.

## Evidencia y alcance

`data/catalogs/c18-2026/verified-photo-priority.json` contiene los recibos de las
290 asociaciones ya verificadas: producto, fotografía, SHA-256, huella del lote y
familia documental. Se deriva de los manifiestos originales y suplementarios
existentes, sin OCR, recortes nuevos ni aprobaciones adicionales. No transforma
validaciones automatizadas anteriores en revisiones humanas.

El repositorio cruza esos recibos con PostgreSQL en cada selección: fotografía
adjunta en posición principal, hash e identidad exactos, URL principal asociada al
objeto, fuente importada y verificada, lotes registrados, derechos confirmados y
operador coincidente. La presencia de una URL, nombre de archivo o fila de galería
por sí sola no basta. El marcador provisional queda excluido expresamente.

La consulta se materializa una vez por petición de catálogo, sin consultas por
producto. Los metadatos de selección se mantienen separados del objeto público
de producto: no se envían recibos, operadores ni costos a los componentes cliente.
Solo se activa en el entorno de desarrollo identificado como
`emdbwbiybqbotwdtlula`. Fuera de él no se consultan tablas de importación documental.

## Orden y composición

- El catálogo general y las colecciones por categoría o marca priorizan las
  fotografías verificadas en su orden predeterminado «Recomendados». Mantienen
  los productos sin fotografía auténtica, el total, filtros y paginación.
- Búsqueda y órdenes explícitos —destacados, novedades y precios— conservan su
  comportamiento. Los enlaces distinguen orden implícito de explícito; filtrar
  sin elegir otro orden no desactiva accidentalmente la prioridad.
- La portada toma candidatos acotados del catálogo general y de las tres marcas.
  Llena hasta ocho destacados, ocho ofertas realmente vigentes y ocho novedades.
  No inventa ofertas para llenar espacios y no cambia `is_featured` en la base.
- Cada selección prefiere fotografías verificadas, equilibra marcas y reduce
  repeticiones de familia y categoría. Las imágenes con lado menor de al menos
  200 píxeles preceden a los recortes muy pequeños; ese umbral no certifica calidad
  de impresión ni reemplaza la validación de identidad.
- Se reservan primero las ofertas para evitar duplicarlas en otros bloques. Si
  faltan fotografías verificadas se usan productos alternativos elegibles; si
  faltan productos distintos no se repiten para completar una sección.
- Las recomendaciones excluyen el producto actual y aplican prioridad y diversidad
  dentro de su categoría. No alteran las imágenes ni sus proporciones.

## Resultado comprobado

En el estado de desarrollo revisado aparecen 16 productos distintos con fotografía
verificada y lado menor de al menos 200 píxeles:

| Sección    | Ésika | Cyzone | L'Bel | Total |
| ---------- | ----: | -----: | ----: | ----: |
| Destacados |     3 |      3 |     2 |     8 |
| Novedades  |     2 |      3 |     3 |     8 |
| Total      |     5 |      6 |     5 |    16 |

No hay ofertas vigentes elegibles para ese bloque. La selección incluye siete
categorías y 16 familias documentales. Hay 284 asociaciones verificadas en
productos publicados y seis en borradores; estos últimos no se muestran.
El catálogo conserva sus 1.050 productos provisionales.

Los números describen la comprobación, no una selección congelada: cambian cuando
el administrador cambia legítimamente la elegibilidad. Los informes de lectura y
las pruebas HTTP de la instancia local quedan en
`output/catalog-import/photo-priority/`.

## Mantenimiento y futura publicación

Las nuevas aprobaciones fotográficas necesitan incorporar sus recibos verificados
al índice de evidencia. No se presume auténtica una subida nueva. Un hash, lote o
asociación que deje de coincidir pierde prioridad sin borrar el producto o la imagen.

No hay migraciones ni nuevos permisos. Para producción se deberá disponer de un
registro equivalente de aprobaciones en el destino autorizado y probar esa
configuración; esta prioridad de desarrollo no habilita recursos remotos ni ventas.
Siguen pendientes los precios y existencias comerciales definitivos, pagos,
entregas, contacto y políticas, además de las fotografías aún no disponibles.
