import { apiRequest } from '@/lib/api-client';

import type { CategoriaEvento, EstadoEvento, Prioridad, TipoApoyo } from '../types';

/** Mirrors Application/Features/Operaciones/Eventos/GetEventosAsignados.cs EventoAsignadoViewModel. */
export type EventoAsignado = {
  id: number;
  estado: EstadoEvento;
  canalReporte: number;
  tipos: string[];
  categorias: CategoriaEvento[];
  latitud: number;
  longitud: number;
  direccion: string | null;
  municipio: string;
  tramo: string | null;
  comentario: string | null;
  fechaHoraReporte: string;
  fechaHoraLlegada: string | null;
  /** 1 Principal, 2 Apoyo, 3 Apoyo solicitado. */
  rol: number;
  /** Agente de la unidad que lo atiende (el de la sesión o su componente). */
  agenteId: number;
  /** Apoyo solicitado (ambulancia o grúa): cuándo se designó y cuándo llegó (null = aún no). */
  fechaHoraSolicitadoApoyo?: string | null;
  fechaHoraLlegadaApoyo?: string | null;
  /** Si la unidad es de apoyo: ambulancia o grúa (según el nivel de su denominación); null si no. */
  tipoApoyo?: TipoApoyo | null;
  /** Apoyos pedidos en el evento que aún no se designan. */
  apoyosPendientes?: TipoApoyo[] | null;
  /** Normal, alta o crítica (los críticos llegan primero). */
  prioridad?: Prioridad;
  /** Unidades de apoyo que siguen en el evento (sin la propia): a quién esperar y a quién entregarlo. */
  apoyos?: ApoyoEnEvento[] | null;
  /** La central espera que la unidad confirme que vio el aviso (ver confirmarRecibido). */
  acusePendiente?: boolean;
  /** Cuándo la unidad marcó «En camino» (ver marcarEnCamino); null = aún no. */
  fechaHoraEnCamino?: string | null;
};

/** Mirrors ApoyoEnEventoViewModel. llego = ya está en el lugar. */
export type ApoyoEnEvento = { unidadId: number; ficha: string; tipoApoyo: TipoApoyo | null; llego: boolean };

/**
 * GET /api/eventos/asignados — eventos pendientes o en curso de la unidad de la sesión (los crea el
 * call center). Una ambulancia o grúa designada lo sigue viendo hasta terminar su participación, aunque la
 * unidad principal ya lo haya completado. A diferencia de los que registra el agente, viven en el servidor: no se guardan en
 * el dispositivo y requieren conexión.
 */
export function getEventosAsignados(token: string) {
  return apiRequest<EventoAsignado[]>('/eventos/asignados', { token });
}

/** PATCH /api/eventos/{id}/iniciar — la unidad llegó al lugar (Pendiente → En curso). */
export function iniciarEvento(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/iniciar`, {
    method: 'PATCH',
    token,
    body: { fechaHoraLlegadaUtc: new Date().toISOString() },
  });
}

/**
 * PATCH /api/eventos/{id}/recibido — acuse de recibo: la unidad vio el evento que le asignó, reasignó o designó la
 * central. Idempotente (repetirlo no cambia la hora). «Llegué» también cuenta como acuse.
 */
export function confirmarRecibido(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/recibido`, { method: 'PATCH', token });
}

/**
 * PATCH /api/eventos/{id}/en-camino — la unidad sale hacia el lugar (principal de un evento pendiente o apoyo
 * solicitado). Cuenta como acuse; idempotente. 409 si ya está en el lugar.
 */
export function marcarEnCamino(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/en-camino`, { method: 'PATCH', token });
}

/** PATCH /api/eventos/{id}/llegada-apoyo — la unidad de apoyo solicitada llegó (el estado del evento no cambia). */
export function confirmarLlegadaApoyo(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/llegada-apoyo`, { method: 'PATCH', token });
}

/** PATCH /api/eventos/{id}/agente — cuál de los dos agentes de la unidad lo atiende. */
export function cambiarAgenteEvento(token: string, eventoId: number, agenteId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/agente`, { method: 'PATCH', token, body: { agenteId } });
}

/**
 * PATCH /api/eventos/{id}/en-espera — la unidad principal da seguridad mientras llega el apoyo que pidió
 * (En curso → En espera de apoyo). 409 si no hay apoyo pedido o en camino. Vuelve a en curso sola cuando el
 * apoyo confirma su llegada.
 */
export function marcarEnEsperaApoyo(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/en-espera`, { method: 'PATCH', token });
}

/** PATCH /api/eventos/{id}/reanudar — retoma la atención sin esperar más el apoyo. */
export function reanudarAtencion(token: string, eventoId: number, motivo: string | null = null) {
  return apiRequest<void>(`/eventos/${eventoId}/reanudar`, { method: 'PATCH', token, body: { motivo } });
}

/** Lo que devuelve un traspaso: quién quedó como responsable. */
export type CambioUnidadEvento = { eventoId: number; unidadId: number; ficha: string; agenteId: number; estado: EstadoEvento; notificada: boolean };

/**
 * PATCH /api/eventos/{id}/traspasar — la unidad principal entrega el evento a un apoyo que ya llegó (la
 * ambulancia), que pasa a ser la responsable y lo cierra. Esta unidad queda libre.
 */
export function traspasarEvento(token: string, eventoId: number, unidadId: number) {
  return apiRequest<CambioUnidadEvento>(`/eventos/${eventoId}/traspasar`, { method: 'PATCH', token, body: { unidadId } });
}

export type ServicioGruaRequest = {
  placa: string | null;
  vehiculo: string | null;
  destino: string;
  comentario: string | null;
  requestId: string;
};

/**
 * POST /api/eventos/{id}/servicios-grua — la grúa registra el vehículo que remolcó y a dónde lo llevó. Si
 * era un apoyo solicitado, confirma su llegada. Idempotente por requestId.
 */
export function registrarServicioGrua(token: string, eventoId: number, body: ServicioGruaRequest) {
  return apiRequest<{ id: number; eventoId: number; registradoUtc: string; esDuplicado: boolean }>(
    `/eventos/${eventoId}/servicios-grua`,
    { method: 'POST', token, body },
  );
}
