# Revisión del catálogo y compra de demostración

Esta revisión continúa desde `fa91658c`, sin repetir búsquedas ni extracciones
fotográficas. Trabaja exclusivamente con el catálogo provisional de
`zuma-development`. No migra, publica ni modifica productos, precios, costos,
inventario, fotografías, pedidos o configuración comercial.

## Defectos corregidos

- Una página del catálogo fuera de rango perdía el total porque `COUNT OVER`
  no produce filas después de un `OFFSET` excesivo. Se reutiliza la consulta
  parametrizada con los mismos filtros y orden para recuperar la primera página.
  No se repite la consulta en las páginas válidas. La interfaz informa la
  recuperación y muestra la página y el total de páginas.
- Los parámetros de URL podían superar los límites del repositorio. Se normalizan
  antes de consultar y los valores del formulario coinciden con los utilizados.
  Los enlaces de paginación conservan únicamente filtros reconocidos y codificados.
- Carrito, cotización y recuperación perdían el timeout cuando un componente
  proporcionaba una señal de cancelación. El cliente compartido combina ambas
  señales, conservando treinta segundos de límite y cancelación por navegación.
- Una respuesta HTML, JSON inválido, contrato incompatible o fallo de red podía
  mostrar detalles técnicos. Ahora produce un mensaje controlado y estado incierto
  `0`; no se interpreta como éxito ni como un rechazo comercial que permita
  descartar la identidad del intento. Los errores HTTP estructurados conservan
  su estado para la recuperación existente del checkout.
- Los controles repetidos del carrito y las tarjetas tienen nombres accesibles
  que identifican producto y presentación. Los campos de cantidad mantienen
  enteros y las validaciones del servidor siguen siendo obligatorias.
- Se añaden defensas de presentación para nombres largos, columnas y campos
  estrechos, navegación que necesita otra línea y objetivos táctiles en móvil.
  El pie conserva un foco visible de alto contraste. Se respeta la preferencia
  de movimiento reducido sin cambiar la identidad visual de la tienda.

## Verificación y límites

La auditoría de lectura recorre las 44 páginas de los 1.050 productos provisionales
y comprueba identidades únicas, marcas, filtros, orden, precios públicos e imágenes.
Los informes y las huellas de integridad se guardan en
`output/catalog-import/local-storefront-audit/`, fuera del contenido versionado.
No contienen credenciales ni filas de datos personales.

Las regresiones se incorporan a `tests/unit/shop-interface.test.mjs`, dentro del
comando existente `npm run test:unit`. Incluyen recuperación de paginación, filtros,
codificación de URL, timeout con cancelación, errores HTTP, respuestas inválidas y
ausencia de detalles internos. La suite comercial existente utiliza persistencia
simulada para checkout, idempotencia, inventario, rollback y concurrencia; ejecutarla
no demuestra que se haya enviado un pedido desde un navegador real.

La compilación y los controles se ejecutan sin archivos privados ni conexión
PostgreSQL, sobre una copia del índice preparado. Betterleaks analiza el índice
completo antes del commit. No se cambian sus reglas, exclusiones ni límites
individuales.

El conector de navegador no estuvo disponible y el control nativo de Windows no
permitió completar una navegación estable. No se afirma haber validado capturas,
interacción táctil, lector de pantalla ni diseños renderizados en resoluciones
concretas. Las defensas CSS requieren todavía revisión visual en móvil y escritorio.

## Prueba manual pendiente

1. Abrir la instancia local autorizada y comprobar portada, encabezado y pie en
   360, 390, 768 y 1.440 píxeles, también con zoom al 200 % y navegación por teclado.
2. Filtrar por marca y categoría; buscar código y nombre; ordenar por precio;
   avanzar, retroceder y quitar filtros. Una página inexistente debe recuperar
   resultados sin perder los filtros.
3. Revisar una ficha con fotografía auténtica y otra con marcador genérico.
   Comprobar proporciones, galería, etiqueta provisional y ausencia de costos.
4. Añadir y quitar variantes, modificar cantidades enteras y recargar el carrito.
   La cotización debe actualizarse y los errores conservar la selección.
5. Abrir el checkout de demostración y verificar su aviso, datos sintéticos,
   pago y entrega simulados. Esta revisión no envía pedidos ni utiliza la cuenta
   del propietario. No introducir datos personales ni habilitar ventas reales.

## Conservación y recuperación

La instancia aislada solo debe recibir archivos del commit verificado, después
de comprobar identidad, integridad e inactividad incompatible. Se respaldan los
archivos reemplazados y su manifiesto; se conservan secretos, certificado y ACL.
Los módulos nuevos se instalan antes que sus consumidores. Se comprueban HTTP,
filtros y protección administrativa después de HMR, sin reinicio si no es necesario.
Ante discrepancias se detiene la actualización; no se restauran tablas ni se
sobrescriben ediciones ajenas.

Los pendientes fotográficos siguen siendo 787 y las fotografías auténticas 290.
El catálogo provisional y el checkout de demostración continúan excluidos de
producción. La comprobación técnica no aprueba precios ni existencias comerciales.
