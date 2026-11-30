# Compra de demostración local

Autorizada únicamente en `zuma-development` (`emdbwbiybqbotwdtlula`). No activa
ventas, cobros, notificaciones ni reservas comerciales. No modifica migraciones,
permisos, Storage, los 1.077 documentos ni sus productos y fotografías.

## Aislamiento

Se reutiliza el checkout y la autorización de Better Auth. La opción explícita
`npm run dev:shop -- --demo` configura `ZUMA_DEMO_CHECKOUT=true` únicamente en el
proceso. El modo exige Node en desarrollo, proyecto autorizado, origen HTTP de
loopback con puerto explícito y ausencia de Vercel. Una configuración incompatible
bloquea; no recurre silenciosamente a ventas normales.

La configuración comercial guardada **no se cambia**. El modo superpone:

- Checkout habilitado solo si existen sus dos registros de métodos reservados.
- WhatsApp y correo vacíos, recuperación por correo y transporte de notificaciones
  deshabilitados antes de cargar cualquier configuración del proveedor.
- Pago «DATOS DE PRUEBA · Sin pago», sin QR ni instrucciones bancarias.
- Entrega «DATOS DE PRUEBA · Sin entrega», con tarifa cero y sin expedición.
- Cinco avisos virtuales e inmutables de demostración. No son políticas comerciales
  publicadas ni filas de `policy_versions`; sus referencias identifican esta
  configuración sintética. Los pedidos reales siguen necesitando políticas reales.
- Cliente sintético predefinido, campos de solo lectura y rechazo del lado servidor
  de datos diferentes o consentimiento promocional.

Los métodos se guardan **inactivos** para satisfacer las claves foráneas existentes.
Fuera del modo demo no aparecen como opciones activas y sus identificadores son
rechazados por la cotización incluso si alguien los activara manualmente.
Las escrituras de configuración comercial están bloqueadas durante la demostración.

Solo se admiten variantes `ZUMA-TEST-…`; los artículos ajenos a esa preparación se
excluyen del catálogo de demostración. Las reglas anteriores siguen excluyendo los
productos provisionales de producción, incluido Vercel.

## Registro y confirmación

Los pedidos se identifican por número `DEMO-…`, métodos reservados y líneas con SKU
de prueba. Se conserva idempotencia, revalidación de precios/disponibilidad,
autenticación administrativa, CSRF y límites de solicitudes.

La confirmación administrativa cambia únicamente el estado del **pedido simulado**
y escribe su evento. No reserva ni descuenta inventario, no consume promociones y
no crea pagos ni trabajo en `notification_outbox`. Despachar, registrar pagos y
editar comercialmente el pedido están bloqueados. Desactivar el modo impide utilizar
su constancia pública y confirmarlo como un pedido comercial.

## Preparación y uso

```powershell
# Proyecto limpio y confirmado; usa configuración privada existente y TLS verificado.
node --conditions=react-server scripts/catalog/demo-checkout.mjs --prepare
npm run dev:shop -- --demo
```

El preparador verifica las nueve migraciones y el destino, conserva un inventario de
huellas anterior en `output/catalog-import/local-demo` y crea únicamente los dos
métodos inactivos. Repetirlo no sobrescribe métodos ni crea duplicados. Un conflicto
de identidad detiene la operación. No se modifican los contactos comerciales.

En la copia aislada, el supervisor debe iniciar `dev:shop` con `-- --demo`; se conserva
un respaldo reversible del código, la caché y el supervisor. No se copian credenciales
administrativas al servidor. La aplicación continúa usando exclusivamente `zuma_app`.

1. Abrir `/catalogo`, buscar un código y abrir su ficha.
2. Elegir variante/cantidad y añadir al carrito.
3. Abrir `/checkout`, comprobar importe, método y datos sintéticos.
4. Leer el aviso de demostración y registrar el pedido.
5. En `/pedido`, comprobar número `DEMO-…` y ausencia de botón de WhatsApp.
6. Con la cuenta administrativa propia, abrir `/admin/pedidos`, revisar y seleccionar
   «Confirmar simulación sin reservar». La contraseña nunca se comparte con el agente.
7. Comprobar que inventario físico, reservado y disponible no cambiaron.

## Inspección y eliminación controlada

```powershell
node --conditions=react-server scripts/catalog/demo-checkout.mjs --inspect
# Borra solo pedidos de demostración comprobados; no toca productos ni métodos:
node --conditions=react-server scripts/catalog/demo-checkout.mjs --cleanup
```

La limpieza usa conexión de mantenimiento verificada y una transacción. Exige
prefijo, ambos métodos propios y exclusivamente SKU provisionales. Se bloquea si
existen movimientos, pagos, notificaciones o revisiones; las restricciones SQL
impiden borrar referencias inesperadas. No usa cascadas ni modifica existencias.
Se eliminan únicamente las líneas, eventos, consentimientos y pedidos identificados.
Las métricas agregadas del límite de solicitudes se conservan. Ante un COMMIT incierto
se inspecciona el estado antes de repetir. Las referencias del navegador a pedidos
eliminados dejan de ser válidas.

Para desactivar, reiniciar sin `--demo`. No hay que restaurar contactos, políticas ni
inventario porque la demostración no los sustituye. Los dos métodos siguen inactivos.

## Pruebas

- `npm run test:unit`: incluye rechazo de producción/orígenes, datos sintéticos y
  bloqueo del transporte de correo.
- `npm run test:demo:integration`: requiere autorización explícita mediante
  `ZUMA_RUN_COMMERCE_INTEGRATION=emdbwbiybqbotwdtlula`. Usa esquema efímero, administrador
  sintético y verifica checkout, reintento, confirmación, falta de stock, autorización,
  bloqueo de pagos/despacho, inventario intacto y limpieza repetible.
- `tests/integration/demo-browser.mjs`: ensayo interactivo con el código real de Next,
  esquema efímero e identidad sintética. No utiliza la sesión del propietario. Debe
  cerrarse mediante su señal de control; elimina el esquema y el servidor temporal.

Las pruebas de demostración no sustituyen las pruebas comerciales de reservas,
concurrencia y pagos reales ni constituyen autorización de publicación.
