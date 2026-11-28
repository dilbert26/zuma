# Importación documental de Ésika, Cyzone y L'Bel

Campaña 18/2026, Bolivia. La autorización comercial de fotografías para las tres
marcas fue confirmada expresamente por el propietario. No es una autorización
para publicar productos ni activar ofertas históricas.

## Fuentes y revisión

`data/catalogs/c18-2026/sources.json` fija las huellas de los tres PDF originales.
Son 160, 100 y 76 páginas físicas respectivamente. Las revistas son rasterizadas:
se extrajo el JPEG original de cada página, porque el viewport del PDF recorta
parte de sus bordes. El OCR de Windows en español fue una ayuda; las decisiones
comerciales están en `review/`, con observaciones y página de origen. Las páginas
giradas y las tablas de tonos se examinaron también visualmente.

Los códigos son cadenas; nunca se convierten a números. Los 1.131 registros
observados se consolidan en 1.115 identidades documentales: 499 Ésika, 361 Cyzone
y 255 L'Bel. Se conservan todas las apariciones y condiciones de precio.
Hay 38 referencias pendientes: dos Ésika, diez Cyzone y 26 L'Bel.
No se importan automáticamente. No se garantiza que el OCR encuentre todos los
artículos; `page-review.json` documenta información ilegible o no identificable.

Un precio de campaña ausente no equivale a cero. Se mantienen separados precio
regular, individual, total por conjunto, importe por unidad condicionado a cantidad,
«desde», regalos y condiciones no soportadas. No se activan promociones.

## Modelo mínimo y compatibilidad

La migración **0008**, independiente de las siete migraciones operativas previas,
crea `catalog_import_batches` y `catalog_source_items`. Es una extensión documental
versión 1; **el contrato operativo permanece en 7** y no se modifican columnas,
funciones, migraciones aplicadas ni el servidor activo del puerto 3001.

Cada referencia conserva unidad de venta, contenido y unidad (ml, L, g, kg), piezas,
dimensiones en cm, presentación, tono, familia, material y componentes de conjuntos.
Un kit mixto no tiene contenido neto agregado. Las dimensiones no son contenido.
Los componentes y regalos no descuentan inventario automáticamente.

Se crea un borrador por identidad documental verificada y se enlaza con la evidencia.
Los códigos de tonos se registran como variantes **detectadas**, no como variantes
operativas: las tablas actuales exigen costo privado y precio de venta aprobado.
Como estos datos no fueron proporcionados, no se inventan ceros ni se reutiliza el
precio del PDF. No se crean variantes operativas, existencias ni disponibilidad.
La agrupación comercial final por familia y la activación de ventas requieren revisión.
Las nuevas marcas y categorías se crean inactivas. Nunca se sobrescriben las existentes.

Los nuevos campos se conservan en la extensión y en el informe; todavía no son
campos editables del formulario comercial existente. Esto evita ampliar la interfaz
o debilitar sus validaciones durante una importación de borradores.

## Seguridad y permisos

- Destino fijo: `emdbwbiybqbotwdtlula`, base `postgres`, esquema `zuma`.
- Cada conexión verifica certificado, TLS 1.3 en ambos tramos, rol y marcador completo.
- La conexión administrativa se utiliza únicamente para DDL y lecturas de control.
- Todas las inserciones del catálogo y de la extensión se realizan con `zuma_app`.
- Lotes: SELECT e INSERT exclusivamente en id, huella, campaña, proyecto, operador,
  documentos y confirmación de derechos. Sin UPDATE ni DELETE.
- Referencias: SELECT; INSERT de identidad, evidencia, producto, medidas y estado;
  UPDATE exclusivamente de `state`, `lease_id`, `lease_until`, `updated_at`.
  No se concede escritura de `variant_id`, modificación de evidencia ni DELETE.
- Claves foráneas RESTRICT, hashes únicos, tipos y restricciones de coherencia.
- Sin rutas HTTP de importación, sesiones simuladas ni credenciales en argumentos.
- La CLI usa los cargadores privados existentes; no copia ni registra secretos.
- Las huellas de cada fila preexistente se comparan al terminar. No se descargan
  datos personales para elaborar los informes de integridad.

## Repetición y recuperación

El lote se identifica por la huella canónica del manifiesto. Cada artículo tiene
identidad y UUID deterministas basados en marca, código, presentación y variante.
Una huella de solicitud diferente no puede reutilizar una identidad importada.

Sin fotografía, borrador y evidencia se confirman en una única transacción breve.
Con fotografía, primero se registra el producto y la fotografía pendiente; después
se libera la transacción, se sube/verifica el objeto y se finaliza su asociación en
otra transacción breve. Nunca se publica el producto durante estas etapas.

Una interrupción deja una referencia `prepared` y una concesión de dos minutos.
Antes de reanudar, inspeccionar su estado y esperar la caducidad de la concesión.
Se consulta el objeto determinista: si existe debe coincidir en bytes y SHA-256;
si no existe, se sube sin sobrescritura. No se borran objetos para ocultar errores.
Una respuesta incierta no autoriza a repetir escrituras a ciegas. La CLI se detiene
ante fallos y espera a los trabajadores ya iniciados antes de cerrar conexiones.

Repetir el mismo manifiesto verifica y reutiliza los registros; no crea productos
ni fotografías adicionales. Un manifiesto revisado necesita una decisión explícita
de actualización; este importador no modifica productos existentes automáticamente.

## Comandos

Requisitos: Node 24.19.0, dependencias del proyecto, Git; para volver a extraer,
Python con PyMuPDF/Pillow y OCR de Windows en español ya disponibles. No se instalan
servidores ni dependencias adicionales. Los PDF, OCR, WebP e informes quedan fuera
del índice Git. La extracción verifica las fuentes y no sobrescribe salidas distintas.

```powershell
py -3.12 -X utf8 scripts/catalog/extract-pdfs.py --source <carpeta-PDF> --destination tmp/pdfs/c18-2026-originals
powershell -File scripts/catalog/ocr-pages.ps1 -Directory tmp/pdfs/c18-2026-originals
py -3.12 -X utf8 scripts/catalog/build-inventory.py --directory tmp/pdfs/c18-2026-originals --evidence data/catalogs/c18-2026/review --output data/catalogs/c18-2026
node --conditions=react-server scripts/catalog/prepare-inventory.mjs --prepare
node --conditions=react-server scripts/catalog/import-development.mjs --inspect
```

La caché OCR nueva queda ligada a la huella de su imagen; una caché anterior sin
esa prueba se rechaza. Conservarla para auditoría y elegir un directorio nuevo;
no se convierte automáticamente en evidencia verificada.

Las escrituras requieren una autorización y una huella explícita:

```powershell
node --conditions=react-server scripts/catalog/import-development.mjs --apply-extension <SHA-256-del-SQL>
node --conditions=react-server scripts/catalog/import-development.mjs --import <SHA-256-del-manifiesto>
```

La migración aplicada no se repite. Antes del COMMIT se verifican estructura,
restricciones, claves, índices y permisos por columna. Después se verifica el
resultado con otra conexión. No se cambia el marcador operativo del esquema.

## Fotografías e informes

Se extrajeron los 336 originales de página. Se prepararon 21 fotografías de artículo
con asociación visual comprobada: nueve Ésika, cuatro Cyzone y ocho L'Bel.
Tres recortes fueron rechazados por superposición o corte. Las demás referencias
siguen pendientes de preparación fotográfica: **no se declara que todas tengan foto**.
Las imágenes mantienen proporciones, se convierten a WebP con el normalizador
existente y se verifican por SHA-256. No se reconstruyen etiquetas ni envases con IA.

En `output/catalog-import/c18-2026/`:

- `review.html`: vista previa local de artículos representativos.
- `inventory.json`: todos los atributos, componentes, precios, condiciones y fuentes.
- `product-review.csv`, `page-review.csv`: revisión exportable; al abrir el CSV,
  declarar la columna código como texto. Se neutralizan prefijos de fórmula.
- `revision-catalogos.xlsx`: códigos almacenados como texto, importes históricos
  numéricos y páginas verificables. No fue probado dentro de Microsoft Excel.
- `import-first.json`, `import-repeat.json`: resultados reales, solo si terminó
  satisfactoriamente la ejecución correspondiente. No son simulaciones.
- `import-progress.json`: progreso al detenerse, sin credenciales ni datos personales.

Antes de publicar: revisar pendientes, completar fotografías y aprobar costo,
precio de Zuma, variantes, existencias o modalidad por encargo. No confundir los
precios de una campaña histórica con una oferta comercial vigente.

No se realiza push ni despliegue. El sitio público y Supabase original se conservan.
