import type { LocalDb, SesionEvento } from '@/features/events/local/eventos-local';
import { ApiError } from '@/lib/api-client';

import { registrarAtenciones, retirarApoyo } from '../api';
import { toPacienteRequest } from '../form';
import {
  atencionesPendientes,
  marcarAtencionesEnviadas,
  obtenerAtenciones,
  registrarErrorAtenciones,
} from './atenciones-local';

const enCurso = new Map<number, Promise<void>>();

/**
 * Envía las atenciones guardadas de un evento (PUT /eventos/{id}/atenciones) y, si se pidió, retira a
 * la ambulancia del evento (queda libre). Es seguro reintentarlo: cada atención lleva su requestId y
 * retirarse dos veces no cambia nada. Si falla, el motivo queda guardado para mostrarlo.
 */
export function enviarAtenciones(db: LocalDb, token: string, sesion: SesionEvento, eventoServerId: number): Promise<void> {
  const previo = enCurso.get(eventoServerId);
  if (previo) return previo;
  const envio = enviar(db, token, sesion, eventoServerId).finally(() => enCurso.delete(eventoServerId));
  enCurso.set(eventoServerId, envio);
  return envio;
}

async function enviar(db: LocalDb, token: string, sesion: SesionEvento, eventoServerId: number) {
  const local = await obtenerAtenciones(db, sesion, eventoServerId);
  if (!local || local.enviadas || local.borrador) return;

  try {
    if (local.pacientes.length) {
      const resultado = await registrarAtenciones(token, eventoServerId, local.pacientes.map(toPacienteRequest));
      // La API devuelve el Id de cada persona: un reenvío posterior ya la encuentra por él y por la clave
      local.pacientes = local.pacientes.map((p, i) => ({ ...p, ciudadanoId: resultado.ciudadanoIds[i] ?? p.ciudadanoId }));
    }
    if (local.retirar) await retirarApoyo(token, eventoServerId);
    await marcarAtencionesEnviadas(db, local.id, local.pacientes);
  } catch (error) {
    const mensaje = error instanceof ApiError || error instanceof Error ? error.message : 'No se pudo enviar la atención.';
    await registrarErrorAtenciones(db, local.id, mensaje);
    throw error;
  }
}

/** Reintenta todas las pendientes de la sesión (p. ej. al volver la señal). Devuelve cuántas se enviaron. */
export async function enviarAtencionesPendientes(db: LocalDb, token: string, sesion: SesionEvento): Promise<number> {
  let enviadas = 0;
  for (const p of await atencionesPendientes(db, sesion)) {
    try {
      await enviarAtenciones(db, token, sesion, p.eventoServerId);
      enviadas++;
    } catch {
      // Queda con su error; se intenta la siguiente
    }
  }
  return enviadas;
}
