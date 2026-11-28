# Fotografías de los catálogos C18/2026

Esta continuación parte del manifiesto documental
`b0e04295f00c586158c55449cad1835ce80f51e0af1c42da49e4a7bea54f1f1a`.
No repite el OCR, la revisión comercial de las 336 páginas ni la importación
de los 1.077 borradores. El propietario confirmó autorización comercial para
utilizar las fotografías de las tres marcas. No se publica ningún producto.

## Evidencia y asociación

Los planes revisados están en `data/catalogs/c18-2026/photo-batches/`.
Conservan marca, código textual, página, rectángulo, decisión y justificación.
Cuando fotografía y código están en páginas distintas, `identityPage` y la nota
explican la relación por nombre y presentación. No se intercambian tamaños,
tonos o códigos porque tengan nombres similares.

Se reutilizan los JPEG originales ya extraídos y su SHA-256 fijado en el registro
de páginas. Los recortes rechazados quedan documentados y no se suben.
Una máscara poligonal revisada puede eliminar fondo exterior: conserva los
píxeles visibles del artículo; no rellena oclusiones ni reconstruye productos.
Se aplica el normalizador WebP existente, sin ampliar la imagen, manteniendo
proporciones y retirando metadatos. No se utiliza generación de IA.

La comprobación visual confirma la asociación documental, pero **no certifica
que cada recorte sea una fotografía comercial definitiva**. Algunos conservan
texto publicitario, precios de campaña o escenografía. Los roll-on pequeños y
otras miniaturas tienen resolución limitada. Antes de producción se debe revisar
la calidad de cada imagen y sustituir las insuficientes por material autorizado
de mayor resolución. No se presenta una campaña histórica como oferta vigente.

## Escrituras y recuperación

`supplement-photos.mjs` solo acepta desarrollo y verifica proyecto
`emdbwbiybqbotwdtlula`, TLS 1.3 en ambos tramos, contrato operativo 7, esquema y
bucket autorizados. La conexión de mantenimiento solo obtiene comprobaciones
de lectura y huellas; las escrituras utilizan `zuma_app`. No hay nueva migración,
GRANT, política RLS, bucket, dependencia ni ruta web.

El lote registra huella canónica y administrador existente. Antes de cada
escritura se comprueban destino, identidad documental, evidencia, administrador,
propiedad del lote y estado borrador. Una fotografía manual, una galería ajena o
una URL principal diferente bloquean el proceso; no se sobrescriben.

1. Una transacción breve reserva la fila `pending`, con UUID y ruta deterministas.
2. Fuera de toda transacción PostgreSQL se consulta/sube/verifica el objeto.
3. Otra transacción breve vuelve a comprobar la identidad y vincula la foto como
   principal, sin cambiar estado, precios, variantes ni existencias.

No se mantiene un bloqueo SQL durante solicitudes a Storage. No se modifica la
evidencia original de `catalog_source_items`: su `photo_id` representa la
instantánea de importación inicial. La asociación vigente se consulta en la
galería `product_photos` y en la URL principal del producto.

Un fallo conserva una referencia pendiente recuperable. Si el POST es incierto,
solo se consulta su resultado; no se repite a ciegas ni se borra el objeto.
Una repetición explícita del mismo lote verifica SHA-256 y bytes, reutiliza las
filas y no vuelve a subir objetos existentes. Las operaciones son secuenciales;
no ejecutar lotes remotos simultáneamente. Un fallo de verificación independiente
detiene la CLI y no autoriza una limpieza destructiva automática.

La comprobación posterior compara estructura y huellas de las 35 tablas,
conserva filas previas de fotografías/lotes y comprueba que solo cambiaron las
dos columnas de referencia principal en los borradores seleccionados. También
compara bucket, RLS y número de objetos. No lee datos personales para informes.

## Comandos y entregables

```powershell
py -3.12 scripts/catalog/review-photo-batch.py data/catalogs/c18-2026/photo-batches/NNN.json
node --conditions=react-server scripts/catalog/supplement-photos.mjs --prepare NNN
# Solo tras revisión visual y autorización de desarrollo:
node --conditions=react-server scripts/catalog/supplement-photos.mjs --apply NNN <huella-del-lote>
node --conditions=react-server scripts/catalog/audit-photos.mjs
```

La preparación no abre conexiones. Las credenciales se cargan privadamente con
los lectores existentes y nunca se pasan por argumentos. Los archivos de
entorno/certificados siguen fuera de Git. No ejecutar el importador documental
completo para añadir fotografías.

En `output/catalog-import/c18-2026/` quedan:

- `photo-association-summary.json`: cantidades reales verificadas por marca.
- `photo-association-review.csv` y `.json`: las 1.077 referencias, asociación,
  pendientes y requisitos de conversión. Al abrir CSV, declarar códigos como texto.
- `photo-association-review.html`: galería local de las imágenes normalizadas,
  con código y página. No requiere publicar la revisión.
- `photo-batches/NNN/`: manifiesto, WebP, contactos, progreso y resultado aplicado.
  `repeated.json` conserva el resultado de una repetición verificada.

Estos artefactos y los originales son locales e ignorados; los planes, código,
incidencias y resumen de resultados se versionan. Los informes no contienen
credenciales, información de administradores ni contenido de otros servicios.

## Incidencias que impiden una asociación automática

`review-issues.json` conserva tres discrepancias constatadas al revisar las fotos:

- L'Bel `20352`: la ficha ampliada de Spécialiste PM muestra `00352`.
- Ésika `10889`: el código del envase Aclarant Protect muestra `10869`.
- L'Bel `07753`: la ficha indica 15 g, mientras el envase/encabezado indican 15 ml.

No se reescribe silenciosamente el historial ya importado ni se suben fotografías
a estas identidades. La corrección futura debe ser trazable, comprobar colisiones
de identidad/código y mantener la evidencia original. No se convierten g a ml.

## Paso al catálogo comercial

El modelo actual admite guardar estos productos como borradores y completar
después una variante operativa mediante la administración existente. El código
comercial se conserva como texto; contenido, unidades, piezas, dimensiones,
componentes y precios históricos permanecen en la extensión documental. No se
suman contenidos de sets ni se cambian unidades para encajar en un campo de ml.

La conversión **no es automática ni está completada**:

- Ningún precio del PDF se convierte en precio vigente de Zuma. Hace falta aprobar
  costo privado, precio de venta, SKU y disponibilidad por variante.
- No se infiere stock ni se activa por defecto la modalidad por encargo.
- Las marcas/categorías importadas están inactivas; deben revisarse antes de publicar.
- Publicar exige fotografía y variante activa, además de relaciones comerciales válidas.
- El panel operativo usa una etiqueta de variante y todavía no edita todos los
  atributos documentales estructurados. Estos no se pierden en PostgreSQL, pero
  requieren una presentación comercial revisada para mostrarlos al comprador.
- La extensión liga una referencia documental a un producto. Agrupar automáticamente
  tonos en un padre común entra en conflicto con su restricción de unicidad y
  necesita una migración/procedimiento específico; no se eliminó esa protección.
- Los sets pueden operarse como SKU propio con disponibilidad aprobada. No existe
  descuento automático del stock de componentes; no debe simularse.

No es necesaria una adaptación destructiva del catálogo para asociar fotos.
La revisión comercial y las tres incidencias anteriores son requisitos previos
a la activación; no se publican ni se crean variantes con valores inventados.

## Resultado verificado de los lotes 002–013

| Marca  | Borradores | Fotos previas | Nuevas | Con principal | Sin foto verificada | Recortes rechazados |
| ------ | ---------- | ------------- | ------ | ------------- | ------------------- | ------------------- |
| Ésika  | 497        | 9             | 71     | 80            | 417                 | 15                  |
| Cyzone | 351        | 4             | 67     | 71            | 280                 | 3                   |
| L'Bel  | 229        | 8             | 42     | 50            | 179                 | 2                   |
| Total  | 1.077      | 21            | 180    | 201           | 876                 | 20                  |

La lectura independiente comprobó una principal asociada por referencia,
201 SHA-256 distintos, cero fotografías pendientes de finalización y conservación
exacta de la evidencia documental. Cada lote verificó también precios, variantes,
existencias, productos ajenos y estructuras. El bucket contiene 204 objetos
(incluidos tres anteriores ajenos a esta importación), con 4.292.908 bytes.

La repetición real del lote 003 reutilizó nueve asociaciones: cero filas nuevas
y cero objetos añadidos. Se comprobó por HTTP público y sin credenciales una
imagen por marca, comparando sus bytes con el SHA-256 aprobado.

Pasaron 595 pruebas unitarias, seis de Preview, ESLint, TypeScript, Prettier,
`npm run check` y compilación sobre copias del índice sin credenciales y con
conexiones PostgreSQL bloqueadas. Quince pruebas corresponden a esta herramienta,
incluidos rollback, propiedad, recuperación de POST incierto y repetición.

**La preparación fotográfica de todo el catálogo todavía no está completada.**
De las 876 referencias sin asociación, 20 tienen un recorte rechazado con motivo
registrado; las otras 856 siguen pendientes de preparación o comprobación
individual. No se afirma que todas sean ambiguas ni que no exista otra fotografía
utilizable. Sesenta y nueve imágenes asociadas tienen un lado menor a 200 píxeles;
necesitan revisión de calidad antes de su publicación comercial.
