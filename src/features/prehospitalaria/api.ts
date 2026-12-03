import { apiRequest } from '@/lib/api-client';

import type {
  AtencionDetalle,
  AtencionPacienteRequest,
  PersonalPrehospitalario,
  RegistrarAtencionesResult,
  SolicitudApoyo,
} from './types';
import type { CategoriaEvento, RolCiudadano, Sexo, TipoApoyo } from '@/features/events/types';

/**
 * POST /api/eventos/{id}/solicitud-apoyo — la unidad en campo pide apoyo: ambulancia (la designa
 * Prehospitalaria; con la cantidad de pacientes) o grúa (la designa el call center). 409 si ya hay un
 * pedido pendiente de ese tipo.
 */
export function solicitarApoyo(
  token: string,
  eventoId: number,
  body: { tipo: TipoApoyo; cantidadPacientes: number | null; comentario: string | null },
) {
  return apiRequest<SolicitudApoyo>(`/eventos/${eventoId}/solicitud-apoyo`, { method: 'POST', token, body });
}

/**
 * PUT /api/eventos/{id}/atenciones — la ambulancia registra la atención de sus pacientes en el
 * evento (también con el evento ya completado). Idempotente por el requestId de cada atención.
 */
export function registrarAtenciones(token: string, eventoId: number, pacientes: AtencionPacienteRequest[]) {
  return apiRequest<RegistrarAtencionesResult>(`/eventos/${eventoId}/atenciones`, { method: 'PUT', token, body: { pacientes } });
}

/** PATCH /api/eventos/{id}/retirar-apoyo — la unidad de apoyo (ambulancia o grúa) terminó su parte y queda libre. */
export function retirarApoyo(token: string, eventoId: number) {
  return apiRequest<void>(`/eventos/${eventoId}/retirar-apoyo`, { method: 'PATCH', token });
}

/** GET /api/agentes/autocomplete?areaOperativa=6 — médicos y reguladores (personal prehospitalario activo). */
export function getPersonalPrehospitalario(token: string) {
  return apiRequest<PersonalPrehospitalario[]>('/agentes/autocomplete', { token, query: { areaOperativa: 6 } });
}

/** Lo que usa la pantalla de atención del detalle del evento (GET /api/eventos/{id}). */
export type EventoParaAtencion = {
  id: number;
  estado: number;
  isActive: boolean;
  latitud: number;
  longitud: number;
  direccion: string | null;
  municipio: string;
  provincia: string;
  comentario: string | null;
  fechaHoraReporte: string;
  tipos: { id: number; nombre: string; categoria: CategoriaEvento }[];
  unidades: {
    unidadId: number;
    ficha: string;
    rol: number;
    agente: string;
    fechaHoraSolicitado?: string | null;
    fechaHoraLlegada?: string | null;
    fechaHoraRetirada?: string | null;
  }[];
  ciudadanos: {
    id: number;
    rol: RolCiudadano;
    identificacion: string | null;
    nombre: string | null;
    apellido: string | null;
    sexo: Sexo;
    telefono: string | null;
    edad: number | null;
    atencion?: AtencionDetalle | null;
  }[];
  solicitudesApoyo?: SolicitudApoyo[] | null;
};

export function getEventoParaAtencion(token: string, eventoId: number) {
  return apiRequest<EventoParaAtencion>(`/eventos/${eventoId}`, { token });
}
