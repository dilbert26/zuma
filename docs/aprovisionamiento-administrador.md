# Aprovisionamiento privado del primer administrador

Estado: herramienta preparada localmente. **No ejecutada contra PostgreSQL.**
Crear la cuenta real y habilitar el login requieren autorizaciones independientes.
No cambia la tienda, las rutas HTTP, las migraciones ni los permisos existentes.

## Componentes y separación

- `scripts/admin/provision-admin.mjs`: terminal privada, lector local limitado y cliente `pg` independiente.
- `scripts/admin/private-input.mjs`: lector raw persistente, acotado y sin eco para las cuatro preguntas.
- `src/services/auth/provision-administrator.ts`: configuración validada, precondiciones y transacción.
- `tests/unit/admin-provisioning.test.mjs`: datos sintéticos, transporte y SQL simulados; hash real de Better Auth.
- `tests/unit/private-input.test.mjs`: flujos UTF-8 sintéticos, pegado, recuperación y errores de entrada.
- Better Auth debe permanecer fijado a 1.7.28. Se usan sus exportaciones públicas
  `hashPassword` y `verifyPassword` de `better-auth/crypto`; no sus adaptadores internos.

El runtime sigue usando exclusivamente `zuma_app`. La conexión administrativa existe
solo durante esta herramienta local; no se importa desde la aplicación ni se reutiliza
en `src/lib/auth.ts`. No se habilita `signUpEmail`, ni siquiera temporalmente.

## Procedimiento futuro, solo después de autorización expresa

1. Revisar los cambios y superar pruebas, controles de calidad y revisión de secretos.
2. Comprobar en Supabase el destino `zuma-development`, referencia `emdbwbiybqbotwdtlula`,
   con Enforce SSL activo y sin operaciones concurrentes. Conservar la configuración TLS.
3. Usar la configuración local ya existente: `ZUMA_DEV_ADMIN_URL` y `ZUMA_DEV_CA_FILE`
   en `.env.zuma-development.local`; CA en `.secrets/zuma-development-ca.crt`.
   No copiar valores al chat, argumentos ni archivos versionados. No se lee `.env.local`.
4. Revisar que la sesión de terminal no esté siendo grabada ni compartida y que el
   proveedor no registre parámetros SQL sensibles. El hash también es información privada.
5. Desde una terminal interactiva local, en la raíz del repositorio, ejecutar:

   ```powershell
   node --conditions=react-server scripts/admin/provision-admin.mjs --execute-development
   ```

6. Escribir la referencia solicitada, correo y contraseña dos veces. Ninguna entrada
   tiene eco. No proporcionar estos valores mediante argumentos, variables persistentes,
   redirecciones, archivos ni al agente. Un gestor de contraseñas puede conservar la
   contraseña fuera del proyecto. El nombre inicial será «Administrador de Zuma».
7. Cada campo se valida antes de solicitar el siguiente. El mínimo se conserva en
   15 puntos de código Unicode, como Zod 4.6.7; el máximo es 128 unidades UTF-16,
   compatible con el límite `String.length` de Better Auth 1.7.28. Los caracteres
   fuera del plano básico pueden ocupar dos unidades. No se recorta, transforma ni
   normaliza la contraseña o su confirmación. Better Auth aplica posteriormente su
   propio algoritmo y normalización interna, sin una implementación criptográfica propia.
8. Se verifica localmente el hash con Better Auth. Solo después se abre la conexión.
9. Se exige endpoint/usuario del proyecto fijado, rol `postgres`, esquema propiedad de
   `postgres`, marcador exacto versión 2 y TLS 1.3 tanto cliente→pooler como upstream.
10. Una transacción con timeouts, bloqueo asesor y bloqueos de las siete tablas de
    autenticación serializa el aprovisionamiento. Exige que todas estén vacías y que
    el rol limitado conserve los permisos revisados. No lee filas del catálogo.
11. Se insertan, con parámetros, exactamente un usuario, una cuenta `credential` y el
    vínculo único habilitado. `account_id=user_id`; solo se almacena el hash en `password`.
    `email_verified=false`: no se simula una verificación de correo que no ha ocurrido.
12. Se verifican relaciones, recuentos, permisos e identidad antes del único COMMIT.
    No se crean sesiones, tokens operativos, registros de correo ni entradas de auditoría
    de catálogo que pretendan representar eventos de autenticación.
13. Se cierran las conexiones. La salida contiene únicamente códigos, motivos y estados
    de transacción/cierre, sin correo, identificadores de cuenta, hash ni diagnósticos SQL.
14. Realizar posteriormente una verificación independiente de solo lectura autorizada
    de los tres registros y cero sesiones; no extraer ni mostrar el hash.

## Errores y recuperación

- `email_invalid`, `password_too_short`, `password_too_long` y
  `password_confirmation_mismatch` distinguen el campo rechazado sin mostrar entradas,
  hashes, longitudes reales ni los issues originales de Zod.
- Se permiten hasta tres intentos de entrada por campo, únicamente antes de conectar.
  Una confirmación distinta permite repetir esa confirmación; no cambia la contraseña
  original. Para cambiarla, cancelar y reiniciar. Nunca se reintentan escrituras.
- `connectionAttempted=false`, `connectionOpened=false`, `connectionClosed=null`
  significan que no se creó ni intentó conectar un cliente. Un intento de conexión
  fallido y un cierre no confirmado se distinguen mediante esos estados; no interpretar
  una conexión no establecida como prueba de que no hubo un intento de red.
- Código 0: COMMIT reconocido y conexión cerrada; no significa que el login esté probado.
- Código 2 antes de COMMIT: bloqueo; se intenta ROLLBACK y se informa si fue reconocido.
- `commit_outcome_uncertain`: COMMIT intentado sin confirmación inequívoca. No reintentar,
  borrar registros ni crear otra cuenta; comprobar el estado mediante lectura autorizada.
- `committed_cleanup_failed`: COMMIT confirmado, cierre no confirmado. No reintentar.
- Un segundo intento con filas existentes se bloquea, sin cambiar la contraseña.
- Cancelación, EOF, entrada no interactiva o timeout del diálogo bloquean y restauran
  el modo del terminal. Los procesos terminados a la fuerza no permiten garantizar limpieza.

## Teclado y pegado en Windows CMD

El lector conserva el flujo durante todas las preguntas. No se retiran los manejadores
entre campos: CR/LF se interpreta como un solo terminador, incluso fragmentado, y las
respuestas pegadas por adelantado se conservan en orden sin eco. Se admite pegado plano
y delimitado (`bracketed paste`), sin consultar el portapapeles. Un pegado delimitado
no se entrega hasta recibir su cierre.

Se recomienda introducir un campo por pregunta. Si se pegan varias respuestas y una
es inválida, se cancela para no reinterpretar las siguientes como reintentos. Más de
cuatro respuestas pendientes, texto adicional al final, UTF-8 incorrecto o secuencias
ambiguas bloquean antes de cualquier conexión. El máximo de memoria es 8 KiB por bloque
recibido y 256 unidades UTF-16 por línea almacenada; los límites de cada campo se
comprueban además al entregarlo. Nunca se acepta una entrada truncada.

- Retroceso borra un punto de código Unicode; no es un editor de grafemas o de cursor.
- Ctrl+U borra expresamente todo el campo actual y permite volver a introducirlo.
- Ctrl+C o Ctrl+D cancelan. EOF y timeout también cancelan.
- Si Ctrl+V entrega el texto del portapapeles como entrada del terminal, se conserva.
  Si entrega únicamente la tecla de control, se rechaza toda la línea con un mensaje:
  pulsar Enter para reintentar o Ctrl+U para borrarla. Usar entonces la opción de pegar
  del propio terminal. La herramienta nunca lee el portapapeles por su cuenta.
- Flechas, Suprimir, Alt/meta codificado como escape y otras secuencias no admitidas
  cancelan con `input_key_unsupported`: no se omiten silenciosamente. Un carácter
  imprimible entregado por AltGr se conserva como texto, sin interpretar modificadores.
- Las contraseñas se comparan exactamente, incluidos espacios y representaciones
  Unicode. No se convierten caracteres para hacer coincidir dos entradas distintas.

El modo raw y el estado activo/inactivo de stdin se restauran antes de invocar el
aprovisionamiento. Esto evita dejar Node esperando indefinidamente tras el resultado.
Se rechazan consumidores previos de stdin y terminales que no confirmen el modo raw;
no se comparte la captura con otros lectores dentro del proceso.

## Pruebas y límites pendientes

Ejecutar `npm run test:unit` no conecta: las conexiones y transacciones son simuladas.
Comprueba validaciones, hash/verificación reales, rollback, COMMIT ambiguo, permisos,
destino, bloqueo concurrente simulado, vínculo, entrada oculta y salidas controladas.
La captura también se probó con datos sintéticos en CMD mediante una TTY Windows
(ConPTY), incluyendo errores y recuperación. El flujo corregido terminó por sí solo
con código 0 y un único ejecutor simulado; no utilizó PostgreSQL. Esto no certifica
todas las distribuciones físicas de teclado, hosts de consola o gestores de portapapeles.
La exclusión y los bloqueos SQL requieren todavía validación real autorizada en desarrollo;
una simulación no demuestra el comportamiento concurrente de PostgreSQL.

No se garantiza eliminar todas las copias de cadenas de la memoria gestionada por Node.js.
No hay promesa de protección frente a un administrador del sistema, capturas de teclado,
inspección de procesos o políticas de registro del proveedor. Los lectores rechazan enlaces
visibles por Node, usan descriptor, identidad BigInt, límites y comprobaciones posteriores;
esto no elimina todas las carreras ni acredita todos los tipos de reparse point de Windows.

Antes de habilitar login: probar con autorización sesiones de ocho horas, revocación,
registro bloqueado, CSRF, vínculo administrativo y logout efectivo incluso ante errores
de PostgreSQL. Better Auth puede responder éxito al logout aunque falle el borrado;
no basta el código HTTP. La recuperación/cambio de contraseña y la auditoría de eventos
de autenticación siguen pendientes; no ampliar permisos ni alterar 0002 automáticamente.

Referencias oficiales: [contraseñas](https://better-auth.com/docs/authentication/email-password),
[modelo de cuentas](https://better-auth.com/docs/concepts/database) y
[sesiones](https://better-auth.com/docs/concepts/session-management).
La API se contrastó también con el paquete local instalado 1.7.28.
