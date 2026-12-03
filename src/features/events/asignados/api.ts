import { apiRequest } from '@/lib/api-client';

import type { CategoriaEvento, EstadoEvento, TipoApoyo } from '../types';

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
};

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

/** PATCH /api/eventos/{id}/llegada-apoyo — la unidad de apoyo solicitada llegó (el estado del evento no cambia). */
export function confirmarLlegadaApoyo(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/llegada-apoyo`, { method: 'PATCH', token });
}

/** PATCH /api/eventos/{id}/agente — cuál de los dos agentes de la unidad lo atiende. */
export function cambiarAgenteEvento(token: string, eventoId: number, agenteId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/agente`, { method: 'PATCH', token, body: { agenteId } });
}
