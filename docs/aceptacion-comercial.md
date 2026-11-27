# Aceptación de la tienda

La publicación y los cobros reales necesitan autorización final. No usar credenciales
ni datos personales reales para los ensayos. No copiar configuraciones de desarrollo
al proveedor productivo. El modo comercial es explícito; la demostración se conserva
cuando no se activa.

## Desarrollo

Con configuración privada runtime ya verificada y contrato comercial aplicado:

```sh
npm run dev:shop
```

El comando conserva el origen local privado. Para otra instancia independiente:
`npm run dev:shop -- --origin http://localhost:3002`. No iniciar dos instancias Next
en la misma carpeta de compilación. El lanzador impide cargar otros archivos .env.
Nunca introducir contraseñas de administración en comandos ni en el chat.

## Recorrido del comprador

- Abrir inicio y catálogo en celular y escritorio. Buscar por nombre, marca y código;
  filtrar por categoría, oferta y disponibilidad y recorrer páginas/orden de precios.
- Abrir un producto publicado; revisar galería, variantes, precio y disponibilidad.
  Los agotados se ven, pero no se pueden comprar bajo modalidad de stock.
- Añadir, cambiar cantidades, quitar artículos y recargar. El carrito se conserva
  sin guardar importes confiables ni datos personales en el navegador.
- Completar nombre y WhatsApp; dirección y ciudad solo para entrega. Correo opcional.
  Revisar condiciones, políticas, entrega y pago. El consentimiento promocional es
  opcional y comienza desmarcado.
- Pulsar una vez y probar doble pulsación/reintento de respuesta perdida con datos
  sintéticos. Debe recuperarse una sola solicitud, sin reserva inicial ni pago ficticio.
- Comprobar constancia, referencia y resumen. Reabrir WhatsApp no crea pedidos.
  Sin número configurado debe indicarse claramente esa limitación.
- Aceptar una revisión únicamente después de leer artículos y total. Retirar el
  consentimiento desde la constancia y verificar su historial administrativo.

## Recorrido del administrador

- Iniciar sesión con la cuenta propia de desarrollo. No compartirla con el agente.
  Crear un producto sintético con variantes y fotografías, elegir principal/orden,
  publicar y comprobarlo en la tienda. Mantener intactos los productos anteriores.
- Registrar entrada de inventario con motivo. Confirmar una solicitud reserva unidades;
  despachar descuenta existencia física una sola vez. Cancelar libera reservas.
- Dos confirmaciones por la última unidad o cupo no pueden ganar simultáneamente.
  Un error o resultado incierto exige consultar estado y conservar la operación.
- Confirmar pagos solo después de verificar su recepción. Seleccionar transferencia,
  QR o efectivo no marca automáticamente como pagado. No aceptar excesos sobre el total.
- Revisar cambios de precio/cantidad antes de confirmar. Conservar la propuesta
  inicial y exigir aceptación de la revisión. Registrar acuerdos y motivos.
- Comprobar que logout, expiración y revocación impiden reutilizar la sesión anterior.
  Costos y datos de clientes solo deben aparecer en páginas administrativas autorizadas.

## Antes de autorizar producción

- Commit candidato limpio, compilación comercial, pruebas y Betterleaks satisfactorios.
- Destino productivo autorizado, cuenta/rol de ejecución limitado, TLS, contrato y
  bucket verificados; secretos independientes. No reutilizar sesiones de desarrollo.
- Contacto comercial, métodos manuales, QR/cuentas reales y opciones de entrega aprobados.
- Cinco políticas definitivas revisadas y publicadas expresamente; privacidad y
  conservación de datos definidas. No publicar textos sintéticos como políticas reales.
- Proveedor de correo y recuperación de contraseña configurados y probados realmente.
  La cola actual registra la falta de proveedor; no demuestra entrega de correos.
- Respaldos diarios con retención de 30 días, fotografías protegidas y restauración
  ensayada. Un respaldo de PostgreSQL no incluye automáticamente Storage.
- Plan de alojamiento apto para comercio, cuotas/concurrencia y límites de subida
  comprobados en Preview autorizado. No dar por probada una ejecución en Vercel.
- Autorización final del propietario para despliegue, dominio e indexación.

Los resultados simulados, los ensayos PostgreSQL aislados, las pruebas HTTP y la
aceptación manual deben registrarse por separado. La aplicación no está aprobada
para ventas reales mientras falten las comprobaciones externas de lanzamiento.
