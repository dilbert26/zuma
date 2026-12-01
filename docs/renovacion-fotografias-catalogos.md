# Renovación progresiva de fotografías C18/2026

Trabajo exclusivo de `zuma-development` (`emdbwbiybqbotwdtlula`). No publica
productos ni cambia precios, costos, existencias, variantes, pedidos o decisiones
históricas de aprobación. Continúa desde las 201 asociaciones verificadas; no
repite OCR, importación documental ni los lotes 002–013.

## Fuentes y derechos

Los originales locales de Ésika, Cyzone y L’Bel mantienen las huellas fijadas en
`data/catalogs/c18-2026/sources.json`. El propietario confirmó autorización
comercial para las tres marcas; el manifiesto conserva
`rightsConfirmedByOwner: true`. Esta declaración no equivale a una licencia
general de cualquier sitio web. Antes de producción corresponde conservar el
respaldo documental del permiso y comprobar su alcance comercial.

Se consultaron fuentes oficiales el 30 de noviembre de 2026:

- [Catálogo digital de Belcorp Bolivia](https://catalogo.somosbelcorp.com/BO):
  la página pública respondió, pero sus consultas anónimas de catálogo devolvieron
  error 400. El servicio de catálogo referenciado por el sitio exigió autorización
  (401). No se intentó eludirla ni utilizar credenciales del portal de consultoras.
- [Sitio de Ésika Bolivia](https://belcorp.esika.com/bo/): la consulta directa no
  proporcionó una ficha utilizable; respondió 503.
- [Catálogo Cyzone Bolivia](https://cyzone.cyzone.com/bo/catalogo/): no permitió
  establecer una correspondencia inequívoca con los códigos de esta campaña.
- [Ficha oficial de Experté Elixir de Luxe](https://lbel.tiendabelcorp.com.co/ligne-experte-elixir-de-luxe-upg/p):
  se identificó el nombre y presentación en el índice público de búsqueda, pero la
  descarga directa respondió 500. No se aprobó una fotografía a partir del nombre.
- [Condiciones oficiales de Belcorp](https://belcorp-store-prd.s3.amazonaws.com/Docs/Legal/AWS/terminos-y-condiciones.pdf):
  el contenido está protegido por propiedad intelectual y no concede una licencia
  abierta de reutilización. No se descargaron fotografías de terceros ni se
  confundió acceso público con autorización de uso.

No se incorporaron imágenes externas de esas páginas. Las fotografías nuevas
proceden exclusivamente de los PDF originales autorizados.

## Resolución y decisiones visuales

PyMuPDF inspeccionó metadatos de las 336 páginas y todos los objetos `/Image` de
los tres PDF: una imagen por página, de 864–865 × 1.057 píxeles, sin originales
ocultos de mayor resolución. Se verificaron las huellas de los PDF y de cada
JPEG nativo utilizado. Las ampliaciones anteriores destinadas a OCR no agregan
detalle y no se usan como fuente fotográfica.

Los planes `photo-batches/014.json` y `015.json` conservan código, página,
coordenadas, decisión y motivo por recorte. La verificación compara el texto de
origen, la presentación y las etiquetas del propio artículo. Las máscaras
exteriores solo eliminan fondo u otros artículos, sin reconstruir ni modificar
los píxeles interiores. Se optimiza a WebP mediante el normalizador existente,
sin ampliación artificial.

Un set se fotografía con sus componentes; no recibe la fotografía de su perfume
individual. Ejemplos: Sweet Black con crema, y Monumental con máscara,
desmaquillador y bálsamo. No se resuelven las discrepancias `20352`/`00352`,
`10889`/`10869` ni `15 g`/`15 ml` del inventario histórico. Las coincidencias
dudosas se rechazan, aunque nombre y precio parezcan corresponder.

Las fotografías de campaña pueden conservar textos o contexto publicitario.
No convierten sus anuncios en especificaciones ni promociones vigentes. Los
recortes pequeños requieren revisión de calidad para producción; no se afirma
haber obtenido mejores originales cuando no están disponibles.

## Integración y recuperación

Se reutiliza el importador privado existente. Su comportamiento predeterminado
continúa aceptando solamente un borrador sin galería. La opción explícita
`--provisional-missing` permite sustituir el marcador genérico compartido de un
producto publicado **solo** si la aprobación inmutable demuestra simultáneamente:

- Administrador habilitado y propietario del registro y del lote documental.
- Propósito provisional exacto y proyecto de desarrollo autorizado.
- Ausencia de aprobación comercial real; existencias simuladas.
- Imagen genérica registrada originalmente y SKU con prefijo `ZUMA-TEST-`.
- Galería vacía o únicamente la fila determinista del mismo lote y hash.

Una imagen manual, una aprobación ajena, otro propósito o una fotografía
preexistente diferente bloquean la operación. No se amplían permisos SQL ni se
modifican migraciones o rutas web. La aplicación de 3001 no necesita reiniciarse:
los cambios son asociaciones de datos compatibles con su galería existente.

Preparación y aplicación autorizada de un lote:

```powershell
node --conditions=react-server scripts/catalog/supplement-photos.mjs --prepare 014
# Revisar manifiesto y contacto visual antes de aplicar; usar su huella exacta.
node --conditions=react-server scripts/catalog/supplement-photos.mjs --apply 014 <SHA_DEL_MANIFIESTO> --provisional-missing
```

Cada intento guarda un respaldo local ignorado por Git con referencias anteriores,
huellas de todas las tablas, estructura y estado del bucket. La reserva es una
transacción breve; la subida y verificación de Storage se hacen fuera de ella;
otra transacción breve asocia la principal. IDs y rutas son deterministas. Un
POST incierto se reconcilia mediante lectura; no se sobrescriben objetos ni se
borran fotografías anteriores. Un objeto pendiente queda registrado y permite
reanudar el mismo manifiesto, sin inventar otra identidad.

Después se comparan las estructuras y todas las filas ajenas, se conserva cada
fotografía anterior y se comprueban todos los campos del producto excepto su URL
y texto alternativo. La evidencia documental y las aprobaciones no se reescriben.
Las repeticiones deben producir cero filas y objetos nuevos.

Si es preciso revertir una asociación, detener el lote y revisar el respaldo:
restaurar únicamente la referencia anterior cuando la actual siga correspondiendo
al objeto creado por ese lote; nunca restaurar una tabla completa ni sobreescribir
ediciones posteriores. Cualquier retirada debe limitarse a la fila y objeto propios
verificados. No se ejecutan borrados automáticos ante incertidumbre.

## Revisión humana

```powershell
node --conditions=react-server scripts/catalog/review-photo-renewal.mjs
```

Genera `output/catalog-import/c18-2026/photo-renewal/review.html`, `review.csv`,
`review.json` y `summary.json` mediante lecturas de desarrollo. La galería permite
filtrar marca, código, nombre y estado, enlaza las páginas nativas y muestra por
separado fotografías aprobadas, recortes rechazados y artículos todavía no
verificados visualmente. Sus enlaces a originales requieren conservar los archivos
locales extraídos. Los informes y contactos no se publican ni se incluyen en Git.

Una referencia sin revisar no se declara ambigua ni imposible de fotografiar.
Permanecen pendientes especialmente tonos sin envase individual identificado,
sets incompletos o compartidos y fuentes oficiales que no pudieron consultarse.
El resultado es una mejora parcial auditable, no la certificación fotográfica
completa de los 1.077 artículos.

## Resultado de los lotes 014 y 015

| Marca  | Referencias | Nuevas fotografías | Con fotografía auténtica | Sin fotografía auténtica |
| ------ | ----------: | -----------------: | -----------------------: | -----------------------: |
| Ésika  |         497 |                 21 |                      101 |                      396 |
| Cyzone |         351 |                 13 |                       84 |                      267 |
| L’Bel  |         229 |                  3 |                       53 |                      176 |
| Total  |       1.077 |                 37 |                      238 |                      839 |

Ambos lotes se repitieron realmente: reutilizaron 19 y 18 asociaciones,
respectivamente, sin añadir filas ni objetos. Se preservaron las 201 fotografías
anteriores. El bucket contiene 242 objetos y 5.096.764 bytes, incluidos tres
objetos ajenos y el marcador genérico previo. No se reemplazaron fotografías
existentes por supuestos originales mayores.

El informe distingue 27 referencias con recorte rechazado y 812 todavía pendientes
de revisión visual individual. Las tres incidencias documentales conocidas siguen
intactas. Hay 76 fotografías asociadas con lado menor a 200 píxeles, incluidas las
69 anteriores: la autenticidad no certifica calidad suficiente para producción.

Una ficha y una imagen pública por marca respondieron 200; los bytes coincidieron
con las huellas aprobadas. El catálogo local respondió 200. Sin cookie, la página
administrativa emitió la redirección de autenticación en streaming de Next.js y
su API respondió 401, sin utilizar la sesión del propietario. La comprobación
inicial esperaba una redirección HTTP tradicional y se corrigió el diagnóstico,
sin modificar código de autenticación. El navegador automatizado no estuvo
disponible; no se afirma una comprobación visual de la interfaz autenticada.

Los resultados cuantitativos y las huellas de lote están registrados en
`data/catalogs/c18-2026/photo-batches/renewal-results.json`. La copia aislada de
3001 permanece en su commit anterior: no necesita actualizar código ni reiniciar
para leer las nuevas asociaciones.

## Galería asistida para la siguiente revisión

La misma `review.html` incorpora ahora revisión individual. No es otra aplicación
ni un endpoint público: funciona como archivo local, sin credenciales ni conexión
de escritura. Se conservan `review.json`, `review.csv` y los originales extraídos.
No se repiten OCR, importaciones ni lotes 002–015.

1. Abrir `output/catalog-import/c18-2026/photo-renewal/review.html` en el navegador.
   Filtrar por marca, categoría, código/nombre/tono y página **del PDF**. La estrella
   prioriza productos publicados con marca/categoría y variante activas que aún
   utilizan el marcador genérico. La cola de baja resolución es independiente.
2. Comparar ficha, presentación, tono, componentes y fotografía actual con la
   página original que aparece al lado. La ampliación al 200 % solo facilita
   inspeccionar píxeles; no mejora la resolución. Los originales permanecen en
   `tmp/pdfs/c18-2026-originals`.
3. Arrastrar un rectángulo o introducir sus coordenadas nativas. Los candidatos
   anteriores se recuperan sin extracciones nuevas. Si se modifica el recorte,
   se retira su máscara anterior y deben confirmarse nuevamente las comprobaciones.
   No hay aprobación de página completa por defecto.
4. Aprobar, rechazar o marcar fuente externa necesaria, con motivo de 10–800
   caracteres. Aprobar exige comprobar marca/código/nombre, presentación, variante
   y totalidad del set cuando corresponda. Otra página exige una referencia
   documental de identidad y justificación explícita. Las incidencias documentales
   conocidas bloquean la aprobación. Declarar insuficiente el PDF exige confirmar
   que se revisaron todas las páginas documentadas de esa referencia.
5. **Exportar las decisiones**. El navegador intenta conservarlas localmente,
   pero no debe ser su único respaldo. El JSON guarda fecha, motivo, código exacto,
   producto, revisión, huella de la página, coordenadas, máscara y confirmaciones.
   «Respaldar todas» conserva el historial completo. «Exportar lote» selecciona
   hasta 25 aprobaciones desde el número indicado, además de rechazos y casos
   externos. No introducir datos personales ni secretos en los motivos.

La aprobación local todavía no sube fotografías. Para aplicar el lote mediante
la herramienta privada existente:

```powershell
# Copiar el JSON descargado al directorio output/catalog-import/c18-2026/photo-renewal/.
# Nombre admitido: review-decisions.json o review-decisions-<12 hex>.json.
node --conditions=react-server scripts/catalog/apply-photo-review.mjs --prepare review-decisions.json 016
# Revisar el resultado y usar exactamente reviewSha256:
node --conditions=react-server scripts/catalog/apply-photo-review.mjs --apply <REVIEW_SHA256> 016
```

Se reserva un número libre desde 016; nunca se reutilizan 002–015 para estas
decisiones. Preparar refresca el inventario por lectura, comprueba individualmente
identidad/revisión/origen y genera un plan compatible con `supplement-photos.mjs`.
No escribe en Supabase. Los rechazos se conservan aunque no haya aprobaciones.
La preparación crea un plan local nuevo y no sobrescribe uno diferente; ante un
fallo local, revisar la causa antes de utilizar otro número o repetir.

Aplicar vuelve a validar documento, plan, manifiesto y píxeles de origen. Reutiliza
la reserva determinista, transacciones breves, comprobaciones de destino/TLS,
backups y verificaciones independientes del importador. Solo admite el borrador
vacío o el marcador provisional autorizado; una fotografía ajena o una de las
238 actuales impide reemplazarla. Repetir el mismo recibo reutiliza su propia
asociación. No se crean rutas arbitrarias, nuevas reglas SQL ni permisos.

Los lotes independientes se vinculan a cada producto y su revisión: una asociación
en otro artículo no invalida decisiones intactas. Al reimportar un respaldo, las
decisiones con revisión cambiada no se incorporan y se informa su cantidad.
Una vez aplicada la asociación se refresca la galería; recargarla para ver el
avance real. Los contadores distinguen fotografías asociadas de aprobaciones
locales aún pendientes de aplicación.

La revisión incluye el nombre operativo. El importador comprueba de nuevo nombre,
marca y categoría bajo bloqueos breves; si el artículo se reutilizó o cambió de
identidad, bloquea antes de reservar o asociar la fotografía. No modifica esos datos.

Un error o timeout detiene el proceso sin reintentos automáticos. Si falla el
refresco posterior, `associationConfirmed: true` indica que la asociación ya se
confirmó: repetir solo la auditoría de lectura antes de decidir otra operación.
Si el error ocurrió durante la aplicación, inspeccionar manifiesto, `progress.json`
y estado remoto antes de reanudar. No borrar productos ni fotografías ajenos.

Las 76 fotografías pequeñas pueden revisarse y solicitar una fuente mejor, pero
esta herramienta **no las sustituye**. Su reemplazo requiere aprobación expresa
de una versión auténtica mejor y un procedimiento específico de sustitución.

`photo-batches/pdf-usability.json` conserva un caso de insuficiencia comprobada en
las páginas documentadas: L’Bel `09513`, Experté Elixir de Luxe 90 ml. La página 48
solo muestra una modelo; la 49 corta la base del envase. Hace falta una fotografía
externa auténtica o nueva evidencia en otra página. Esto no declara imposibles
los otros 838 casos ni autoriza reconstruir el envase. Las fotografías externas
necesitan también identidad y derechos verificados antes de incorporarse.

La galería usa CSP con hash del script, escapa el JSON y bloquea conexiones de
escritura desde el navegador. El JSON exportado es entrada no confiable y se
valida nuevamente en Node; no representa una sesión Better Auth ni una firma
criptográfica de aprobación. La ejecución privada corresponde al operador local
autorizado. La instancia de 3001 no necesita actualizarse para esta ampliación.

## Validación automatizada autorizada

El propietario autorizó asociar fotografías mediante inspección automatizada,
sin simular revisiones humanas. El acta `photo-batches/automated-001.json` registra
`method: automated_visual`, `agent: codex`, `humanReviewed: false`, confianza,
evidencia de identidad, evidencia visual, páginas, rectángulo/máscara y huellas
del original y del WebP normalizado. «Alta» se refiere a identidad y encuadre;
no certifica una resolución elevada ni representa una probabilidad estadística.

Se reutilizaron las imágenes nativas existentes: sin OCR, descargas nuevas,
reimportación, generación de envases ni repetición de lotes 002–015. Se examinaron
las 839 referencias pendientes por metadatos y vistas de conjunto de las 218
páginas que las contienen. Esas vistas no equivalen a aprobar individualmente
cada artículo. Los 56 candidatos seleccionados se comprobaron además a resolución
nativa y mediante recortes. Los demás quedan **sin aprobar**, por evidencia
insuficiente; no se declara que todos sean irrecuperables. Se descartaron envases
tapados o incompletos y se conservan los tres bloqueos documentales previos.

```powershell
# Solo archivos locales; requiere la instantánea previa guardada en automated-001.
node --conditions=react-server scripts/catalog/prepare-automated-photo-review.mjs
```

El generador solo consume el acta explícita de inspección; no aprueba productos
por nombre, OCR, categoría ni cercanía de un código. Comprueba las huellas,
identidades y píxeles, genera tres documentos de 25, 25 y 2 aprobaciones y un
informe de las 839 referencias en `photo-renewal/automated-001/decisions-all.json`
y `decisions-all.csv`. No conecta con Supabase ni sube imágenes. No debe volver
a ejecutarse sobre un estado cambiado para fabricar una nueva aprobación.

Los JSON exportados se preparan y aplican con `apply-photo-review.mjs`, igual que
los lotes anteriores. La nueva validación exige confianza alta, etiqueta explícita
de automatización y correspondencia del hash de los píxeles con el manifiesto
realmente preparado, tanto antes de emitir el recibo como antes de aplicar.
Conserva los controles de identidad, propietario, duplicados y fotografías ajenas.

El respaldo global previo `automated-001/remote-before.json` conserva cantidades,
huellas de las tablas, estructuras, imágenes anteriores y referencias principales.
Cada lote añade su respaldo previo, manifiesto, progreso y resultado. La aplicación
modifica únicamente la referencia principal del producto autorizado y crea su
fotografía y registro de lote; Storage se ejecuta entre transacciones SQL breves.
No cambia evidencia documental, aprobaciones comerciales, variantes, importes,
existencias ni pedidos.

Si una escritura queda incierta, detener el lote e inspeccionar sus identificadores
y objetos por lectura antes de reanudar el mismo recibo. Repetir un recibo confirmado
reutiliza la misma fotografía; no crea otra ni sube otro objeto. Una eventual
recuperación debe comprobar primero que cada fotografía y objeto pertenece a ese
manifiesto, sigue siendo el único añadido al producto y no recibió modificaciones
posteriores. Solo entonces puede restaurarse la referencia anterior del respaldo
y retirarse la asociación propia mediante un procedimiento separado y autorizado.
No borrar imágenes anteriores ni ejecutar una limpieza genérica del bucket.

Las imágenes estrechas se conservan con sus píxeles originales, sin ampliación
artificial. El informe y la cola existente permiten identificar su baja resolución.
Una sustitución futura requerirá una fuente auténtica de mejor calidad y revisión
independiente. Las 238 fotografías previas permanecen protegidas.

Resultado de esta ejecución: 52 asociaciones nuevas, 28 Ésika, 15 Cyzone y 9
L’Bel. Quedan 290 referencias con fotografía auténtica y 787 pendientes. No se
aprobaron las otras 786 referencias por evidencia insuficiente o conflicto; el
caso restante conserva la necesidad documentada de una fuente externa. El acta
incluye los cuatro candidatos descartados durante la inspección y las tres
incidencias documentales anteriores. Ninguno se corrigió por suposición.

Las 52 URL públicas respondieron con WebP y huella correcta. Las 49 referencias
publicadas se comprobaron por HTTP en ficha y búsqueda del catálogo local;
los otros tres productos siguen como borradores. Se inspeccionaron las cinco
hojas de las imágenes descargadas de Storage. No se afirma una prueba manual
de navegador autenticado. Las rutas administrativas reales `/admin` y
`/api/admin/importados` conservaron la protección sin usar la sesión del dueño.
La sonda inicial utilizó por error `/admin/productos` y GET en una API solo POST;
se corrigió la sonda, sin modificar ni relajar autenticación.

Los lotes 016–018 terminaron con código 0. Repetir 018 confirmó cero fotografías
nuevas, dos reutilizadas y cero objetos añadidos. La comprobación global comparó
las huellas de datos comerciales y estructuras y las filas completas de las
fotografías anteriores: permanecen intactas. Storage conserva bucket y políticas.
Se añadieron 27 imágenes estrechas: la cola de baja resolución pasa de 76 a 103.
No se amplió su resolución artificialmente.

El resumen versionado está en `photo-batches/automated-results.json`. La vista
de las 52 asociaciones es `photo-renewal/automated-001/associated.html`, y la
verificación independiente está en `automated-001/verification.json`. Esos
artefactos locales acompañan a los recibos y respaldos. La instancia 3001 no
se actualizó ni reinició: ya lee las nuevas referencias desde PostgreSQL.
