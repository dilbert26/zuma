export const orderStatusLabels = {
  pending: "Pendiente",
  confirmed: "Confirmado",
  dispatched: "Despachado",
  cancelled: "Cancelado",
};

/** Solo describe capacidades del servidor; no acredita entrega ni habilita envíos. */
export function mailStatusMessage(capabilities: {
  mailUnavailable: boolean;
  notificationsEnabled: boolean;
  recoveryEnabled: boolean;
}) {
  if (capabilities.mailUnavailable) {
    return "La configuración de correo no está disponible o no es válida. Los avisos y la recuperación permanecen deshabilitados hasta corregirla";
  }
  if (capabilities.notificationsEnabled && capabilities.recoveryEnabled) {
    return "El correo está configurado para avisos y recuperación. Esto no acredita la recepción de mensajes: debe verificarse con el proveedor antes del lanzamiento";
  }
  if (capabilities.notificationsEnabled || capabilities.recoveryEnabled) {
    return "La configuración de correo está incompleta. Revisa por separado los avisos y la recuperación antes del lanzamiento";
  }
  return "Las notificaciones y recuperación por correo están pendientes de un proveedor autorizado. No se envían mensajes automáticamente";
}

export const inventoryMovementLabels: Record<string, string> = {
  entry: "Entrada",
  exit: "Salida",
  adjustment: "Ajuste",
  reserve: "Reserva",
  release: "Liberación",
  dispatch: "Despacho",
};

export const orderEventLabels: Record<string, string> = {
  created: "Solicitud registrada",
  reviewed: "Revisada",
  confirmed: "Confirmada",
  cancelled: "Cancelada",
  dispatched: "Despachada",
  payment: "Pago recibido",
  note: "Observación",
  configuration: "Configuración",
  policy: "Política publicada",
  payment_review: "Pago en revisión (no confirmado)",
  preparing: "Preparación",
  delivered: "Entregado",
};
