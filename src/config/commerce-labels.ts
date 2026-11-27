export const orderStatusLabels = {
  pending: "Pendiente",
  confirmed: "Confirmado",
  dispatched: "Despachado",
  cancelled: "Cancelado",
};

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
};
