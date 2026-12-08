/**
 * Atenciones prehospitalarias en el dispositivo (tabla atenciones_prehospitalarias, lib/db/migrate.ts v10).
 *
 * La ambulancia trabaja sobre un evento que ya existe en el centro (lo registró la vial o lo asignó la
 * central): sus pacientes y atenciones se guardan aquí como borrador mientras los llena y quedan en cola
 * hasta que la API los confirma (PUT /eventos/{id}/atenciones). Una fila por evento y sesión.
 */
import type { LocalDb, SesionEvento } from '@/features/events/local/eventos-local';

import type { PacienteForm } from '../form';

export type AtencionesLocales = {
  id: number;
  eventoServerId: number;
  pacientes: PacienteForm[];
  /** Al enviarlas, la ambulancia también termina su parte en el evento. */
  retirar: boolean;
  /** Ya confirmadas por la API (no queda nada por enviar). */
  enviadas: boolean;
  /** Aún se está llenando: no se envía en los reintentos automáticos. */
  borrador: boolean;
  syncError: string | null;
  updatedAt: string;
};

type Fila = {
  id: number;
  evento_server_id: number;
  pacientes: string;
  retirar: number;
  synced: number;
  sync_error: string | null;
  updated_at: string;
};

function aModelo(f: Fila): AtencionesLocales {
  let pacientes: PacienteForm[] = [];
  try {
    const leidos: unknown = JSON.parse(f.pacientes);
    if (Array.isArray(leidos)) pacientes = leidos as PacienteForm[];
  } catch {
    // Fila dañada: se trata como sin pacientes
  }
  return {
    id: f.id,
    eventoServerId: f.evento_server_id,
    pacientes,
    retirar: !!f.retirar,
    enviadas: f.synced === 1,
    borrador: f.synced === 2,
    syncError: f.sync_error,
    updatedAt: f.updated_at,
  };
}

const COLUMNAS = 'id, evento_server_id, pacientes, retirar, synced, sync_error, updated_at';

export async function obtenerAtenciones(db: LocalDb, sesion: SesionEvento, eventoServerId: number): Promise<AtencionesLocales | null> {
  const fila = await db.getFirstAsync<Fila>(
    `SELECT ${COLUMNAS} FROM atenciones_prehospitalarias WHERE evento_server_id = ? AND agente_id = ? AND unidad_id = ?`,
    eventoServerId,
    sesion.agenteId,
    sesion.unidadId,
  );
  return fila ? aModelo(fila) : null;
}

/** Guarda los pacientes: como borrador o, con `listas`, en la cola para enviar. */
export async function guardarAtenciones(
  db: LocalDb,
  sesion: SesionEvento,
  eventoServerId: number,
  pacientes: PacienteForm[],
  retirar: boolean,
  listas: boolean,
  ahora: Date = new Date(),
): Promise<void> {
  await db.runAsync(
    `INSERT INTO atenciones_prehospitalarias (evento_server_id, agente_id, unidad_id, pacientes, retirar, synced, sync_error, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(evento_server_id, agente_id, unidad_id)
     DO UPDATE SET pacientes = excluded.pacientes, retirar = excluded.retirar, synced = excluded.synced, sync_error = NULL, updated_at = excluded.updated_at`,
    eventoServerId,
    sesion.agenteId,
    sesion.unidadId,
    JSON.stringify(pacientes),
    retirar ? 1 : 0,
    listas ? 0 : 2,
    ahora.toISOString(),
  );
}

export async function marcarAtencionesEnviadas(db: LocalDb, id: number, pacientes: PacienteForm[]) {
  await db.runAsync(
    'UPDATE atenciones_prehospitalarias SET synced = 1, sync_error = NULL, pacientes = ? WHERE id = ?',
    JSON.stringify(pacientes),
    id,
  );
}

export async function registrarErrorAtenciones(db: LocalDb, id: number, mensaje: string) {
  await db.runAsync('UPDATE atenciones_prehospitalarias SET sync_error = ? WHERE id = ? AND synced = 0', mensaje, id);
}

/** Pendientes de enviar de la sesión (para reintentar cuando vuelve la señal). */
export async function atencionesPendientes(db: LocalDb, sesion: SesionEvento): Promise<AtencionesLocales[]> {
  const filas = await db.getAllAsync<Fila>(
    `SELECT ${COLUMNAS} FROM atenciones_prehospitalarias WHERE agente_id = ? AND unidad_id = ? AND synced = 0 ORDER BY updated_at`,
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map(aModelo);
}

/**
 * Atenciones de la sesión que el centro aún no tiene, por número de evento: `borradores` todavía se están
 * llenando (solo las envía el agente al terminarlas) y `enCola` están listas esperando señal. Bloquean el
 * cierre de sesión.
 */
export async function atencionesSinEnviar(db: LocalDb, sesion: SesionEvento): Promise<{ borradores: number[]; enCola: number[] }> {
  const filas = await db.getAllAsync<{ evento_server_id: number; synced: number }>(
    'SELECT evento_server_id, synced FROM atenciones_prehospitalarias WHERE agente_id = ? AND unidad_id = ? AND synced <> 1 ORDER BY updated_at',
    sesion.agenteId,
    sesion.unidadId,
  );
  return {
    borradores: filas.filter((f) => f.synced === 2).map((f) => f.evento_server_id),
    enCola: filas.filter((f) => f.synced !== 2).map((f) => f.evento_server_id),
  };
}

/** Borra las ya enviadas hace más de `dias` días (el centro ya las tiene). */
export async function purgarAtencionesEnviadas(db: LocalDb, ahora: Date, dias = 7) {
  const limite = new Date(ahora.getTime() - dias * 24 * 60 * 60 * 1000).toISOString();
  await db.runAsync('DELETE FROM atenciones_prehospitalarias WHERE synced = 1 AND updated_at < ?', limite);
}
