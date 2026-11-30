# Verificación comercial de desarrollo — 29/11/2026

Base revisada: `038fb4b734c0668937f723452705cd5bd0bf08ab`, rama `main`.
Se conservaron los módulos existentes; no se rediseñó la tienda ni se habilitaron
ventas o servicios de producción.

## Arquitectura y comportamiento comprobados

- La revisión documental y la aprobación pertenecen a `CatalogApprovalRepository`.
  Una aprobación explícita crea una variante con SKU único, costo privado, precio
  de venta y saldo inicial, con movimiento y auditoría dentro de una transacción.
  La evidencia y los importes históricos no se utilizan como precios vigentes.
- `CommerceRepository` sirve el catálogo público, revalida el carrito y calcula
  cotizaciones con importes enteros en centavos. El cliente no fija el total.
- El checkout guarda una solicitud pendiente con artículos e importes históricos,
  referencia idempotente y prueba privada de recuperación. No reserva inventario.
- La confirmación administrativa revalida las condiciones y reserva unidades. El
  despacho descuenta cantidad física y libera la reserva; cancelar una solicitud
  confirmada libera la reserva sin aumentar las existencias físicas.
- Seleccionar un método manual no registra un pago. Su confirmación administrativa
  es independiente e idempotente. El fallo de notificación no pierde el pedido.
- Better Auth, autorización en servidor y validación de origen siguen activos.
  PostgreSQL usa el rol limitado `zuma_app`; Storage conserva la clave en servidor.

## Aceptación integral ejecutada

`tests/integration/commercial-flow.test.mjs` ejecuta un proceso separado, con
`commerce-fixture.mjs` y `launch-web-fixture.mjs`. Utiliza exclusivamente
`emdbwbiybqbotwdtlula`, TLS 1.3 verificado en ambos tramos y un esquema efímero
`zuma_acceptance_…`. Las nueve migraciones revisadas se reproducen solo allí;
no se reaplican sobre `zuma`. El administrador, la ficha documental, el producto,
los importes, las existencias, las políticas y los pedidos son sintéticos.

La prueba sube una imagen geométrica sintética a una clave nueva, verifica su
lectura pública y la elimina por su identidad y hash. No modifica las fotografías
importadas. Las operaciones runtime usan `zuma_app`; la conexión de mantenimiento
solo prepara y elimina el esquema de ensayo. No usa la cuenta del propietario.

Resultado final: **11 escenarios, 12 pruebas con el contenedor, cero fallidas,
cero omitidas; código 0**. El trabajador duró 268,4 segundos, incluyendo preparación,
compilación, consultas remotas y limpieza. El contenedor externo también pasó.

1. Aprobar y publicar una ficha sintética con foto real; conservar su precio
   histórico separado y evitar otra variante o saldo al repetir la aprobación.
2. Servir catálogo, ficha, carrito y checkout desde una copia compilada de Next;
   no exponer costos. Recuperar el carrito serializado y comprobar su caducidad.
3. Rechazar totales manipulados, consentimiento ausente y cotización desactualizada.
4. Resolver dos envíos concurrentes de una operación mediante un único pedido,
   recuperación privada y reintento idéntico. Rechazar datos o prueba diferentes.
5. Verificar login sintético, pedido visible en administración, CSRF y registro
   público bloqueado.
6. Impedir confirmar si el precio cambió después del checkout.
7. Provocar un fallo SQL al registrar el evento y comprobar rollback de reserva
   y estado del pedido.
8. Competir por la última unidad: una confirmación válida y otra rechazada, sin
   inventario negativo. Rechazar compra o ajuste que comprometa la reserva.
9. Cancelar y liberar una sola vez; confirmar otro pedido y registrar un único
   pago manual ante dos envíos concurrentes; rechazar exceso o cambio de importe.
10. Despachar una sola vez, conservar el agotado visible y bloquear nuevos pedidos
    sin existencias.
11. Cerrar sesión y comprobar que la misma cookie ya no autoriza escrituras.

Se comprobó también la ausencia de una transacción runtime abierta al subir el
objeto. La limpieza confirmó la eliminación del objeto propio, las cuentas,
sesiones y registros del esquema efímero. La comparación de huellas anteriores
verifica los datos comerciales existentes sin exportar sus contenidos.

### Contención y recuperación

Con el guard de identidad antes de cada consulta, uno de los dos envíos idénticos
recibió HTTP 201 y el otro HTTP 503 con PostgreSQL `55P03` (`lock_timeout`). El
ensayo no convierte ese error en éxito: exige una respuesta controlada, un solo
pedido persistido, recuperación con la referencia privada y posterior reintento
idempotente. Cualquier otro 5xx hace fallar la prueba. No se ampliaron timeouts,
se omitieron bloqueos ni se cambiaron reglas comerciales para obtener el resultado.

El arnés anterior omitía `data/`, requerido ahora por las incidencias documentales
importadas desde el código del panel. Se corrigió la copia de los metadatos antes
de la compilación de aceptación. No fue necesario modificar lógica comercial.

### Ejecución expresa

```powershell
$env:ZUMA_RUN_COMMERCE_INTEGRATION = 'emdbwbiybqbotwdtlula'
try {
  npm run test:commercial-flow:integration
} finally {
  Remove-Item Env:ZUMA_RUN_COMMERCE_INTEGRATION -ErrorAction SilentlyContinue
}
```

Requiere autorización vigente de escrituras sintéticas en desarrollo y la
configuración privada ya existente. Sin la variable, se omite sin conectar ni
leer credenciales. No forma parte de instalación, compilación o pruebas unitarias.
Los procesos publican solo nombres de pruebas, códigos HTTP/SQL y resúmenes;
no conservan informes originales, cookies, claves ni cuerpos HTTP.

El servidor de ensayo usa un puerto loopback efímero. Reproduce el ingreso de IP
confiable de Vercel solo en ese proceso. No reinicia ni reemplaza la instancia 3001.
Los adaptadores de persistencia se introducen únicamente en la copia temporal y
no son código de despliegue. La compilación canónica se comprueba por separado.

## Estado real y requisitos pendientes

La lectura inicial encontró 1.077 fichas todavía en borrador, 201 con fotografía
principal y cero aprobaciones comerciales. Checkout desactivado; WhatsApp sin
configurar; cero métodos activos de pago/entrega y cero políticas publicadas.
No se completaron esos parámetros con valores ficticios en el esquema real.

Antes de publicar, el propietario debe proporcionar/aprobar:

- Selección comercial, identidad, imagen, precio de venta, costo privado y
  existencias comprobadas por SKU; modalidad stock o encargo. Resolver las
  incidencias documentales bloqueantes antes de aprobar esas fichas.
- WhatsApp y contacto comercial, métodos manuales e instrucciones/QR públicos,
  zonas, tarifas y condiciones de entrega/recojo.
- Textos comerciales y de privacidad definitivos y proveedor/remitente de correo
  para avisos y recuperación administrativa.
- Destino productivo independiente autorizado, configuración privada, respaldos
  y restauración verificados, y autorización final para publicar.

La política comprobada permite varias solicitudes pendientes por la última unidad;
solo una puede confirmarse. La constancia no garantiza una reserva, venta ni pago.
Si se desea otra política, requiere una decisión comercial y una tarea separada.

Esta aceptación prueba HTTP real y persistencia PostgreSQL/Storage de desarrollo,
además de la lógica del carrito; no vuelve a certificar interacción visual en un
navegador, dispositivos móviles ni un despliegue real en Vercel. La aceptación
visual anterior y la candidata del 27/11 son antecedentes, no una certificación
del alojamiento actual. No se efectuaron cobros, envíos ni contactos reales.

El procedimiento de publicación, separación de entornos y recuperación permanece
en `docs/lanzamiento-comercial.md`. No borrar pedidos, pagos o migraciones para
revertir código. Ante un resultado incierto, comprobar su estado antes de reintentar.
