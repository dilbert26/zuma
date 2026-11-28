# Correo y recuperación de acceso

El contrato 7 prepara avisos y recuperación sin contratar ni activar servicios.
Hay un adaptador HTTP de Resend sustituible, sin SDK ni nuevas dependencias. No
se ha utilizado una clave real de correo, verificado un remitente ni enviado un
mensaje externo. El propietario debe aprobar proveedor, costos, dominio y tratamiento
de datos antes de activarlo.

## Configuración privada posterior

En desarrollo, `.env.zuma-mail.local` debe estar ignorado por Git y restringido al
propietario y las identidades administrativas imprescindibles del sistema:

| Variable           | Contenido                                       |
| ------------------ | ----------------------------------------------- |
| ZUMA_MAIL_PROVIDER | resend, si se aprueba esa alternativa           |
| ZUMA_MAIL_FROM     | Remitente verificado en el proveedor            |
| ZUMA_MAIL_API_KEY  | Clave de envío privada con el alcance necesario |

Introducirla por un canal local privado; nunca en el chat, argumentos de procesos,
historial, registros o archivos versionados. El formato no acredita autenticidad.
No reutilizar la clave de Supabase. La primera prueba real necesita autorización.
Después, `npm run dev:shop -- --mail` habilita la carga explícita. Sin ese flag no
se leen claves de correo ni se envían mensajes. En producción se usan variables
privadas del servidor y `ZUMA_MAIL_ENABLED=true`; no se copia el archivo local.

## Cola de solicitudes

El pedido se confirma antes de contactar al proveedor. El mensaje inicial queda
congelado: referencia, fecha, nombre informado, artículos, cantidades, importes y
enlace administrativo protegido. No incluye costos, contraseñas, cookies ni claves.
El destinatario procede de la identidad administrativa; el navegador no lo elige.

Una transacción breve reclama la tarea con lease de 90 segundos. HTTP ocurre fuera
de la transacción, con timeout de 10 segundos. El panel permite reintentos de la
misma carga y clave de idempotencia, hasta 20 intentos y 23 horas y 30 minutos desde
el primero. Después hay que revisar el proveedor antes de coordinar otro aviso.
No se repite automáticamente un resultado incierto.

Sin proveedor o ante fallos el pedido permanece registrado. Una interrupción entre
registro y envío deja la tarea para revisión. No se configuró cron ni webhook de
entrega: `sent` acredita aceptación por el proveedor, no recepción en la bandeja.
Fuentes: [API oficial](https://resend.com/docs/api-reference/emails/send-email) e
[idempotencia de 24 horas](https://resend.com/docs/dashboard/emails/idempotency-keys).

## Recuperación y permisos

Better Auth 1.7.28 genera tokens y hashes oficiales. El enlace dura 15 minutos y
solo se consume una vez. Token, revocación de sesiones y nuevo hash se confirman
en una transacción PostgreSQL. Una consulta independiente comprueba la revocación.
El enlace usa el fragmento de `/admin/recuperar`, que no viaja en HTTP. Se elimina
del historial antes del formulario y permanece solo en memoria. No hay tokens o
contraseñas en localStorage. Se exige origen exacto y límites de intentos; las
respuestas no confirman si un correo existe. El registro público sigue bloqueado.

Fuente: [Better Auth](https://www.better-auth.com/docs/authentication/email-password),
contrastada con el código instalado de 1.7.28. Los errores originales se propagan
al límite HTTP redactado para evitar que Better Call los imprima.

La migración añade eventos y seis columnas de cola. Permisos nuevos de zuma_app:
SELECT/INSERT en eventos sin edición/borrado; UPDATE solo password/updated_at en
cuentas; SELECT/INSERT/DELETE en verification; UPDATE de lease/mensaje/resultado;
EXECUTE del trigger SECURITY INVOKER. No crea cuentas ni cambia contraseñas previas.
La bitácora no guarda contraseñas, tokens, IP ni correos completos; los intentos
se seudonimizan mediante HMAC. La recuperación se cierra sin contrato/proveedor.

El ejecutor con `--communications` es de solo lectura. `--apply` requiere autorización
vigente, destino/TLS/huellas verificados, transacción y comprobación independiente.
No usarlo sobre producción ni repetir un COMMIT incierto.

Las pruebas usan PostgreSQL real aislado, Better Auth real y correo simulado:
rollback, consumo concurrente, revocación, expiración y cola. No certifican claves,
DNS, recepción de mensajes, Vercel ni recuperación productiva.
