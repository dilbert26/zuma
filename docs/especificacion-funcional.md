# Zuma: especificación funcional aprobada

Estado: requisitos aprobados; implementación progresiva. Este documento no acredita
que las funciones descritas estén disponibles. El bloque 1 entrega fundamentos y
pruebas unitarias; no entrega una tienda operativa ni una base de datos migrada.

## Contexto y límites

Tienda de perfumes, cosméticos, belleza y accesorios femeninos, inicialmente para
Santa Cruz de la Sierra, Bolivia. Catálogo permanente, inventario propio y artículos
por encargo, precios en bolivianos (BOB, presentación Bs), promociones como estrategia
comercial y atención/cierre inicial por WhatsApp. Sin cuenta obligatoria de clienta,
sin pasarela de pago y con un único administrador en la fase 1.

Se conserva el monolito modular Next.js App Router, TypeScript estricto, React,
Tailwind, Node.js y PostgreSQL mediante pg/SQL parametrizado. Supabase se limita a
PostgreSQL: no SDK, Auth, REST ni Storage. Vercel es alojamiento previsto, no una
publicación autorizada. El dominio inicial previsto es vercel.app.

La interfaz será Mobile First, elegante y ligera: rosado suave, crema/marfil,
dorado discreto y borgoña, con tipografía legible, precios/ofertas destacados y
buen comportamiento en conexiones móviles lentas. No se publicarán datos ficticios
ni pantallas de demostración como si fueran funcionalidades comerciales.

## Fase 1: alcance obligatorio

### F1-CAT — Catálogo, variantes y material visual

- Inicio comercial, catálogo y detalle públicos, búsqueda por nombre, marca y código,
  filtros y ordenamiento, productos destacados y banners administrables.
- Marcas y categorías administrables. Cada producto tiene categoría y puede carecer
  de marca; cada variante pertenece a un producto y tiene código único, etiqueta,
  costo privado, precio normal y modalidad explícita stock/por encargo.
- Estados de producto: borrador, publicado, desactivado. Una variante puede estar
  inactiva. Los borradores/desactivados y variantes inactivas no se exponen como oferta.
- Fotografía principal compartida por las variantes. Referencias en PostgreSQL;
  archivos persistentes externos al sistema de archivos efímero del alojamiento.
- Las cargas deberán validarse, optimizarse y autorizarse. Validar una URL no equivale
  a validar bytes de imagen, permisos de carga, proveedor, tamaño o tipo real.
- Agotados visibles; no comprables como stock. No convertir silenciosamente una
  compra de stock en un encargo. La comprabilidad requiere consultar inventario real.

### F1-PRE — Dinero y promociones

- Costo de adquisición privado por variante, separado del precio público normal.
  No devolver costos en respuestas públicas, componentes cliente ni correos de pedido.
- Calcular en servidor; no confiar en importes, descuentos o disponibilidad del navegador.
- Descuentos porcentuales y precios especiales, con fechas/horas de vigencia,
  límites de unidades por pedido y cupos totales de campaña.
- Aplicación al producto completo o variantes seleccionadas; elegir el mejor precio
  válido entre ofertas sencillas, sin acumular descuentos incompatibles.
- Una solicitud pendiente no reserva existencias ni cupos. Los cupos se consumen
  únicamente al confirmar administrativamente dentro de una transacción.
- El cálculo deberá producir un desglose verificable de unidades normales/promocionadas.
  Las reglas monetarias iniciales están en modelo-comercial.md; el motor de campañas
  y la optimización de carrito no están implementados en el bloque 1.

### F1-CAR — Carrito sin cuenta

- Conservar variantes y cantidades en el navegador; caducar tras 30 días sin actividad.
- Al recuperar, revalidar publicación, precios, promociones y disponibilidad e informar
  cambios relevantes. El carrito no es una reserva de inventario ni de cupos.
- No limpiar antes de confirmar que la solicitud existe en PostgreSQL.
- Después del éxito, limpiar el carrito activo y conservar durante 30 días en el mismo
  navegador una referencia y resumen mínimo de la última solicitud.
- Reabrir WhatsApp con esa referencia sin crear otro pedido.

### F1-SOL — Registro de solicitud y recuperación

- Pedir únicamente nombre y número de WhatsApp como datos obligatorios iniciales;
  no exigir dirección ni cuenta. Validar entradas en servidor.
- Revalidar artículos, variantes, precios y disponibilidad; registrar en PostgreSQL
  una solicitud con número único y copia histórica de nombres, variantes, cantidades,
  importes y promociones, además de las versiones de políticas vigentes.
- Mostrar constancia, permitir copiar resumen y abrir WhatsApp con referencia y artículos.
  La constancia no es factura ni venta confirmada. Abrir WhatsApp no confirma envío.
- Impedir doble pulsación, utilizar identificador único de operación e idempotencia
  persistente. Un reintento debe recuperar el mismo pedido; una misma operación con
  un contenido distinto debe producir conflicto, no otra solicitud silenciosa.
- Recuperarse ante interrupciones después del commit y antes de recibir la respuesta.
  Una referencia pública adivinable no debe permitir consultar datos personales ajenos.

### F1-PED — Administración de pedidos

- Lista de nuevos, revisados y pendientes; detalle, historial, observaciones y acuerdos
  de WhatsApp registrados manualmente, sin borrar el historial.
- Edición controlada antes de confirmar, revisión de importes y constancia de aceptación
  de cambios. La confirmación debe comprobar la revisión de importe aceptada.
- Revalidar precios, ofertas, cupos y existencias; confirmar y reservar transaccionalmente,
  sin disponibles negativos ni sobreconsumo de campaña.
- Cancelación completa y liberación de las reservas correspondientes, una sola vez.
  No tratar mercadería ya despachada como una reserva pendiente: sus efectos físicos
  y cualquier devolución necesitan transiciones explícitas y trazables.

### F1-INV — Inventario y reservas

- Por variante: cantidad física, reservada y disponible (física menos reservada),
  mínimo configurable y alertas administrativas de nivel bajo.
- Entradas, salidas, ajustes, reservas, liberaciones e historial de movimientos.
- Cada ajuste manual registra anterior, nueva, diferencia, motivo obligatorio,
  fecha/hora y administrador. No puede comprometer unidades reservadas.
- Confirmar reserva; despachar registra salida y libera la reserva correspondiente,
  evitando descontar dos veces. Las operaciones repetidas no duplican movimientos.
- Dos operaciones simultáneas por la última unidad/cupo no pueden confirmarse ambas.
  Se requieren pruebas reales de concurrencia sobre PostgreSQL aislado.

### F1-ADM — Acceso administrativo

- Un administrador por correo/contraseña; sin registro público ni sistema multiusuario.
- Sesiones protegidas, recuperación por enlace temporal de uso único, revocación de
  sesiones anteriores al cambiar contraseña, límite de intentos y eventos de seguridad.
- Reautenticación para acciones sensibles y autorización en servidor en cada operación.
- Panel de productos, variantes, marcas, categorías, banners, promociones, inventario,
  pedidos, configuración, políticas y alertas. No habilitar CRUD sin protección.

### F1-NOT — Correo y mensajería

- Después de registrar, mostrar la solicitud como nueva y avisar por correo al administrador:
  número, fecha, nombre, artículos, variantes, cantidades, importe y enlace protegido.
- Nunca incluir costos. Un fallo de correo no revierte el pedido registrado.
  Registrar fallos y permitir reintentos controlados; preparar una tarea persistente
  junto al pedido, no confiar en trabajo en memoria después de responder en Vercel.
- Proveedor de correo pendiente de selección/configuración; no declarar un envío real
  funcional por haberlo simulado en pruebas.
- Abstracción de WhatsApp basada inicialmente en enlaces tradicionales. No integrar
  OpenWA ahora. Las futuras APIs no deben obligar a reconstruir los pedidos.

### F1-PRI — Políticas y privacidad

- Páginas públicas: privacidad, condiciones, entregas/recojo, cancelaciones, cambios
  y devoluciones. Enlaces desde tienda/formulario y aviso resumido de privacidad.
- Consentimiento promocional voluntario, desmarcado inicialmente; no condiciona pedir.
  Conservar historial de aceptación y revocación y un procedimiento administrativo
  para solicitudes de privacidad.
- Editor sencillo con borradores, vista previa, historial y publicación expresa;
  versiones publicadas inmutables y referenciadas por cada solicitud.
- Textos provisionales claramente identificados hasta revisión/aprobación del propietario.
  La retención de datos del servidor debe definirse con esa revisión; los 30 días
  del navegador no autorizan borrar automáticamente el historial comercial.

### F1-OPS — Operación y calidad

- Separar desarrollo, pruebas y producción. Datos ficticios para pruebas; no restaurar
  datos reales sin procedimiento autorizado.
- Respaldos automáticos diarios PostgreSQL, retención 30 días y restauraciones periódicas
  probadas. Proteger y poder recuperar fotografías. Capacidades no verificadas todavía.
- Proteger sesiones, formularios, cargas y entradas; mínimo privilegio, errores controlados
  y registros sin secretos. Conservar TLS, server-only y controles actuales.
- Pruebas de negocio, integración, concurrencia, permisos, recuperación y móvil.
  No publicar con defectos críticos/graves; menores solo con aceptación documentada.
- No ejecutar push, despliegues, configuración remota o migraciones sobre producción
  sin autorización. Considerar siempre los despliegues automáticos asociados al repositorio.

## Fase 2: gestión comercial ampliada, no implementar todavía

- Importación Excel/CSV con plantilla, validación, vista previa y aprobación.
- Actualizaciones controladas de costos y precios.
- Combos flexibles, descuentos por cantidad, combinación de productos/variantes y
  promociones que requieran recálculo del carrito.
- Gestión avanzada de artículos por encargo.
- Pagos QR, transferencia y efectivo registrados manualmente; anticipos, abonos,
  pagos parciales y saldos.
- Estados e historiales independientes de pedido comercial, pago, entrega y encargo.
- Entregas parciales por artículo, cantidad y fecha; cancelaciones parciales controladas.
- Recálculo de promociones al modificar un pedido y aceptación expresa del nuevo importe.
- Reembolsos pendientes/efectuados; reversión motivada de pagos incorrectos y nuevo
  asiento correctivo sin borrar el original.

## Fase 3: análisis y optimización, no implementar todavía

- Reportes comerciales ampliados, análisis de ventas y campañas, saldos/cobros,
  evaluación de productos destacados y optimización avanzada de promociones del carrito.
- Posibles integraciones futuras de WhatsApp mediante proveedores intercambiables.

## Secuencia aprobada y dependencias

1. Fundamentos comerciales y pruebas puras (bloque actual).
2. PostgreSQL aislado, migraciones verificadas y repositorios; autorización aparte.
3. Autenticación y base administrativa antes de permitir modificaciones.
4. Catálogo administrativo, fotografías y banners.
5. Inventario y reservas.
6. Tienda pública Mobile First.
7. Precios/promociones.
8. Políticas/privacidad antes de aceptar solicitudes.
9. Carrito, solicitud idempotente, constancia y WhatsApp; preparar notificación persistente.
10. Confirmación/cancelación/despacho administrativo.
11. Correo, reintentos y operación.
12. Verificación integral, restauraciones y preparación de publicación; no publicar aún.

La recuperación de contraseña depende del proveedor de correo aunque las notificaciones
comerciales se cierren después. Los costos nunca forman parte del contrato público.
Cada bloque requiere sus pruebas y la siguiente autorización; el bloque 1 no autoriza
conectarse, ejecutar SQL, modificar servicios ni comenzar el bloque 2.
