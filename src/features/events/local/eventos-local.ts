/**
 * Eventos guardados en el dispositivo (SQLite, esquema en lib/db/migrate.ts).
 *
 * Ciclo de vida en la app:
 *   1. El agente registra el evento → se guarda aquí "en curso" (nada se envía todavía).
 *   2. Puede editarlo cuantas veces quiera; los cambios quedan solo en el dispositivo.
 *   3. Para cerrarlo elige el tipo de cierre → queda "por enviar" (aún editable).
 *   4. Lo envía → POST /api/eventos ya completado; queda "enviado" y de solo lectura.
 *
 * Un evento que asignó el call center vive en el servidor hasta que el agente lo edita: entonces se
 * trae aquí (server_id = su número) y sigue el mismo ciclo; al enviarlo va con PUT /api/eventos/{id}.
 * Los que registra el agente reciben server_id cuando la API los crea (aunque falten fotos por subir).
 *
 * Solo depende de la interfaz mínima de la base (no de React ni de expo-sqlite), para poder
 * probarlo con cualquier SQLite.
 */
import {
  EstadoEventoValue,
  RolCiudadanoValue,
  SexoValue,
  type CategoriaEvento,
  type EstadoEvento,
  type RegistrarEventoRequest,
  type RolCiudadano,
  type Sexo,
} from '../types';
import type { FotoEvidencia } from '@/features/scan/fotos';

import { toRegistrarEventoRequest, type EventoForm, type InvolucradoForm, type VehiculoForm } from '../form/evento-form';

/** Subconjunto de SQLiteDatabase (expo-sqlite) que se usa aquí. */
export type LocalDb = {
  runAsync(sql: string, ...params: SqlParam[]): Promise<{ lastInsertRowId: number; changes: number }>;
  getAllAsync<T>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, ...params: SqlParam[]): Promise<T | null>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
};
type SqlParam = string | number | null;

/** Dueño del evento: la sesión que lo registró y con la que debe enviarse. */
export type SesionEvento = { agenteId: number; unidadId: number };

/** Lo que el listado de la app agrupa en pestañas. */
export type EstatusLocal = 'en_curso' | 'por_enviar' | 'enviado';

export const ESTATUS_LOCAL_LABELS: Record<EstatusLocal, string> = {
  en_curso: 'En curso',
  por_enviar: 'Por enviar',
  enviado: 'Enviados',
};

/** Nombre y categoría de cada tipo elegido (para listar sin conexión). */
export type TipoEventoInfo = { id: number; nombre: string; categoria: CategoriaEvento };

export type EventoLocalListItem = {
  localId: number;
  serverId: number | null;
  estatus: EstatusLocal;
  estado: EstadoEvento;
  tipos: string[];
  categorias: CategoriaEvento[];
  ciudadanoPrincipal: string | null;
  /** Primer vehículo registrado. */
  vehiculoDescripcion: string | null;
  totalVehiculos: number;
  totalPersonas: number;
  direccion: string | null;
  fechaHoraReporte: string;
  tipoCierreId: number | null;
  /** Nombre en el catálogo del dispositivo (null si el tipo ya no está en él). */
  tipoCierre: string | null;
  /** Agente que atiende (null = el de la sesión). */
  agenteAtiendeId: number | null;
  syncError: string | null;
  /** La API rechazó el último envío (4xx definitivo): el envío automático no lo reintenta. */
  envioRechazado: boolean;
};

export type EventoLocal = {
  localId: number;
  serverId: number | null;
  estatus: EstatusLocal;
  estado: EstadoEvento;
  tipoCierreId: number | null;
  tipoCierre: string | null;
  fechaHoraCompletado: string | null;
  syncError: string | null;
  form: EventoForm;
};

export class EventoNoEditableError extends Error {
  constructor() {
    super('El evento ya fue enviado y no puede modificarse.');
    this.name = 'EventoNoEditableError';
  }
}

// ------------------------------------------------------------------ Filas

type EventoRow = {
  id: number;
  request_id: string;
  server_id: number | null;
  estado: number;
  latitud: number;
  longitud: number;
  provincia_id: number | null;
  municipio_id: number;
  direccion: string | null;
  comentario: string | null;
  fecha_hora_reporte_utc: string;
  fecha_hora_llegada_utc: string | null;
  fecha_hora_completado_utc: string | null;
  tipo_cierre_id: number | null;
  /** cat_tipos_cierre.nombre (LEFT JOIN). */
  tipo_cierre: string | null;
  agente_atiende_id: number | null;
  synced: number;
  sync_error: string | null;
  /** v12. */
  envio_rechazado: number;
};

type CiudadanoRow = {
  id: number;
  evento_id: number;
  rol: number;
  identificacion: string | null;
  nombre: string | null;
  apellido: string | null;
  sexo: number;
  /** Años (v7). */
  edad: number | null;
  /** Foto de la cédula pendiente de subir (v8). */
  foto_uri: string | null;
  foto_request_id: string | null;
  telefono: string | null;
  nacionalidad_id: number | null;
  vehiculo_id: number | null;
  /** Arreglo JSON de Ids de tipos de evento (v6). */
  tipo_evento_ids: string;
};

type VehiculoRow = {
  id: number;
  evento_id: number;
  clave: string;
  placa: string | null;
  placa_no_estandar: number;
  tipo_vehiculo_id: number | null;
  marca_id: number | null;
  marca_texto: string | null;
  modelo_id: number | null;
  modelo_texto: string | null;
  color_id: number | null;
  color_texto: string | null;
  /** Arreglo JSON de Ids de tipos de evento (v6). */
  tipo_evento_ids: string;
  /** Foto de la placa pendiente de subir (v8). */
  foto_uri: string | null;
  foto_request_id: string | null;
};

/** Vehículo con sus nombres según los catálogos del dispositivo (LEFT JOIN). */
type VehiculoListadoRow = VehiculoRow & {
  tipo_vehiculo: string | null;
  marca: string | null;
  modelo: string | null;
  color: string | null;
};

const SELECT_EVENTO = `SELECT e.*, tc.nombre AS tipo_cierre
  FROM eventos e LEFT JOIN cat_tipos_cierre tc ON tc.id = e.tipo_cierre_id`;

const estatusDe = (row: { synced: number; estado: number }): EstatusLocal =>
  row.synced ? 'enviado' : row.estado === EstadoEventoValue.Completado ? 'por_enviar' : 'en_curso';

const FILTRO_ESTATUS: Record<EstatusLocal, string> = {
  en_curso: `synced = 0 AND estado <> ${EstadoEventoValue.Completado}`,
  por_enviar: `synced = 0 AND estado = ${EstadoEventoValue.Completado}`,
  enviado: 'synced = 1',
};

const texto = (valor: string) => (valor.trim() ? valor.trim() : null);

// ------------------------------------------------------------------ Escritura

/**
 * Crea el evento (sin `localId`) o reemplaza sus datos. Lo enviado ya no se puede editar.
 * Tipos, vehículos y personas se reescriben completos: son parte del evento. Cada vehículo
 * conserva su clave (la del formulario), con la que las personas indican en cuál iban.
 */
export async function guardarEventoLocal(
  db: LocalDb,
  form: EventoForm,
  sesion: SesionEvento,
  tipos: TipoEventoInfo[],
  ahora: Date = new Date(),
  localId?: number,
): Promise<number> {
  // Misma conversión que el envío: si no es convertible no debe guardarse
  const request = toRegistrarEventoRequest(form);
  const ahoraIso = ahora.toISOString();
  let id = localId ?? 0;

  await db.withTransactionAsync(async () => {
    if (localId === undefined) {
      const result = await db.runAsync(
        `INSERT INTO eventos (request_id, estado, latitud, longitud, provincia_id, municipio_id, direccion, comentario,
           fecha_hora_reporte_utc, fecha_hora_llegada_utc, agente_id, unidad_id, agente_atiende_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        request.requestId,
        EstadoEventoValue.EnCurso,
        request.latitud,
        request.longitud,
        form.provinciaId,
        request.municipioId,
        request.direccion,
        request.comentario,
        request.fechaHoraReporteUtc,
        request.fechaHoraLlegadaUtc,
        sesion.agenteId,
        sesion.unidadId,
        form.agenteAtiendeId,
        ahoraIso,
        ahoraIso,
      );
      id = result.lastInsertRowId;
    } else {
      const result = await db.runAsync(
        // En los propios, reporte y llegada son la hora en que el agente encontró el evento (puede
        // ajustarla); en un asignado el reporte es el del centro y la llegada la registra el servidor
        `UPDATE eventos SET latitud = ?, longitud = ?, provincia_id = ?, municipio_id = ?, direccion = ?, comentario = ?,
           agente_atiende_id = ?,
           fecha_hora_reporte_utc = CASE WHEN server_id IS NULL THEN ? ELSE fecha_hora_reporte_utc END,
           fecha_hora_llegada_utc = CASE WHEN server_id IS NULL THEN ? ELSE fecha_hora_llegada_utc END,
           sync_error = NULL, envio_rechazado = 0, updated_at = ?,
           -- La central ya lo tiene: el cambio se le envía solo (publicarCambios)
           cambios_pendientes = CASE WHEN server_id IS NOT NULL THEN 1 ELSE cambios_pendientes END
         WHERE id = ? AND synced = 0`,
        request.latitud,
        request.longitud,
        form.provinciaId,
        request.municipioId,
        request.direccion,
        request.comentario,
        form.agenteAtiendeId,
        request.fechaHoraReporteUtc,
        request.fechaHoraLlegadaUtc,
        ahoraIso,
        localId,
      );
      if (result.changes === 0) throw new EventoNoEditableError();
      await db.runAsync('DELETE FROM evento_tipos WHERE evento_id = ?', localId);
      await db.runAsync('DELETE FROM evento_ciudadanos WHERE evento_id = ?', localId);
      await db.runAsync('DELETE FROM evento_vehiculos WHERE evento_id = ?', localId);
    }

    const tipoPorId = new Map(tipos.map((t) => [t.id, t]));
    for (const tipoId of request.tipoEventoIds) {
      const info = tipoPorId.get(tipoId);
      await db.runAsync(
        'INSERT INTO evento_tipos (evento_id, tipo_evento_id, nombre, categoria) VALUES (?, ?, ?, ?)',
        id,
        tipoId,
        info?.nombre ?? null,
        info?.categoria ?? null,
      );
    }

    const vehiculoIdPorClave = new Map<string, number>();
    // request.vehiculos y request.ciudadanos siguen el orden del formulario: de ahí salen las fotos
    for (const [i, v] of request.vehiculos.entries()) {
      const foto = form.vehiculos[i]?.fotoPlaca ?? null;
      const result = await db.runAsync(
        `INSERT INTO evento_vehiculos (evento_id, clave, placa, placa_no_estandar, tipo_vehiculo_id, marca_id, marca_texto,
           modelo_id, modelo_texto, color_id, color_texto, tipo_evento_ids, foto_uri, foto_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        v.clave,
        v.placa,
        v.placaNoEstandar ? 1 : 0,
        v.tipoVehiculoId,
        v.marcaId,
        v.marcaTexto,
        v.modeloId,
        v.modeloTexto,
        v.colorId,
        v.colorTexto,
        JSON.stringify(v.tipoEventoIds),
        foto?.uri ?? null,
        foto?.requestId ?? null,
      );
      vehiculoIdPorClave.set(v.clave, result.lastInsertRowId);
    }

    for (const [i, c] of request.ciudadanos.entries()) {
      const foto = form.involucrados[i]?.fotoIdentificacion ?? null;
      await db.runAsync(
        `INSERT INTO evento_ciudadanos (evento_id, rol, identificacion, nombre, apellido, sexo, telefono, nacionalidad_id, vehiculo_id,
           tipo_evento_ids, edad, foto_uri, foto_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        c.rol,
        c.identificacion,
        c.nombre,
        c.apellido,
        c.sexo,
        c.telefono,
        c.nacionalidadId,
        c.vehiculoClave ? (vehiculoIdPorClave.get(c.vehiculoClave) ?? null) : null,
        JSON.stringify(c.tipoEventoIds),
        c.edad,
        foto?.uri ?? null,
        foto?.requestId ?? null,
      );
    }
  });

  return id;
}

/**
 * Cierra el evento en el dispositivo (queda "por enviar"). Puede volver a llamarse para cambiar
 * el tipo de cierre mientras no se haya enviado; la hora de cierre es la del primer cierre.
 */
export async function cerrarEventoLocal(db: LocalDb, localId: number, tipoCierreId: number, ahora: Date = new Date()) {
  const result = await db.runAsync(
    `UPDATE eventos SET estado = ?, tipo_cierre_id = ?, fecha_hora_completado_utc = COALESCE(fecha_hora_completado_utc, ?),
       sync_error = NULL, envio_rechazado = 0, updated_at = ?
     WHERE id = ? AND synced = 0`,
    EstadoEventoValue.Completado,
    tipoCierreId,
    ahora.toISOString(),
    ahora.toISOString(),
    localId,
  );
  if (result.changes === 0) throw new EventoNoEditableError();
}

/**
 * Trae al dispositivo un evento asignado por el call center para completarlo y enviarlo como los
 * demás. Conserva su número en el servidor y su fecha de reporte (la del call center).
 */
export async function importarEventoAsignado(
  db: LocalDb,
  sesion: SesionEvento,
  serverId: number,
  fechaHoraReporte: string,
  form: EventoForm,
  tipos: TipoEventoInfo[],
  ahora: Date = new Date(),
): Promise<number> {
  const localId = await guardarEventoLocal(db, form, sesion, tipos, ahora);
  await db.runAsync('UPDATE eventos SET server_id = ?, fecha_hora_reporte_utc = ? WHERE id = ?', serverId, fechaHoraReporte, localId);
  return localId;
}

export async function marcarEnviado(db: LocalDb, localId: number, serverId: number) {
  await db.runAsync('UPDATE eventos SET synced = 1, server_id = ?, sync_error = NULL, envio_rechazado = 0 WHERE id = ?', serverId, localId);
}

/**
 * Guarda el número que dio la API apenas se crea el evento, antes de subir las fotos: si estas
 * fallan, el reintento va por PUT (idempotente por requestId) y el evento ya no se puede descartar
 * como si el centro no lo tuviera.
 */
export async function asignarServerId(db: LocalDb, localId: number, serverId: number) {
  await db.runAsync('UPDATE eventos SET server_id = ? WHERE id = ? AND synced = 0 AND server_id IS NULL', serverId, localId);
}

/**
 * Guarda el motivo del último envío fallido. `rechazado`: la API lo rechazó con un error que no se arregla
 * reintentando (4xx); el envío automático deja de intentarlo hasta que el agente lo corrija o lo envíe a mano.
 */
export async function registrarErrorEnvio(db: LocalDb, localId: number, mensaje: string, rechazado = false) {
  await db.runAsync(
    'UPDATE eventos SET sync_error = ?, envio_rechazado = ? WHERE id = ? AND synced = 0',
    mensaje,
    rechazado ? 1 : 0,
    localId,
  );
}

/**
 * Cerrados de la sesión que el envío automático debe intentar: sin enviar y sin rechazo de la API. Primero
 * los que se cerraron hace más tiempo.
 */
export async function porEnviarAutomatico(db: LocalDb, sesion: SesionEvento): Promise<number[]> {
  const filas = await db.getAllAsync<{ id: number }>(
    `SELECT id FROM eventos
     WHERE agente_id = ? AND unidad_id = ? AND ${FILTRO_ESTATUS.por_enviar} AND envio_rechazado = 0
     ORDER BY COALESCE(fecha_hora_completado_utc, fecha_hora_reporte_utc), id`,
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map((f) => f.id);
}

/**
 * Descarta un evento que registró el agente y aún no envió (p. ej. guardado por error o duplicado).
 * Los asignados por el centro no se descartan aquí: los anula el centro. Devuelve las fotos que
 * tenía, para borrarlas del teléfono.
 */
export async function descartarEventoLocal(db: LocalDb, localId: number, sesion: SesionEvento): Promise<string[]> {
  const fila = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM eventos WHERE id = ? AND agente_id = ? AND unidad_id = ? AND synced = 0 AND server_id IS NULL',
    localId,
    sesion.agenteId,
    sesion.unidadId,
  );
  if (!fila) throw new EventoNoEditableError();
  return borrarEventos(db, [localId]);
}

/**
 * Quita del dispositivo los asignados sin enviar que el centro ya no tiene abiertos para la unidad
 * (anulados, completados o reasignados): enviarlos fallaría siempre y bloquearían el cierre de sesión.
 * `vigentes`: números de los asignados que devolvió la API. Devuelve los números retirados y sus fotos.
 *
 * Que falte en la lista no basta para borrar uno ya cerrado aquí ("por enviar"): puede ser que el
 * servidor ya lo completó con este envío y falten fotos (o que el envío esté en curso), o que sea uno
 * propio con server_id cuyas fotos no subieron. Para esos decide `cerradoYaNoSeEnvia`, que consulta
 * al servidor; ante la duda se conservan.
 */
export async function retirarAsignadosNoVigentes(
  db: LocalDb,
  sesion: SesionEvento,
  vigentes: number[],
  cerradoYaNoSeEnvia: (serverId: number, requestId: string) => Promise<boolean>,
): Promise<{ serverIds: number[]; fotos: string[] }> {
  const filas = await db.getAllAsync<{ id: number; server_id: number; request_id: string; estado: number }>(
    'SELECT id, server_id, request_id, estado FROM eventos WHERE agente_id = ? AND unidad_id = ? AND server_id IS NOT NULL AND synced = 0',
    sesion.agenteId,
    sesion.unidadId,
  );
  const retirar: typeof filas = [];
  for (const f of filas) {
    if (vigentes.includes(f.server_id)) continue;
    if (f.estado !== EstadoEventoValue.Completado || (await cerradoYaNoSeEnvia(f.server_id, f.request_id))) retirar.push(f);
  }
  if (retirar.length === 0) return { serverIds: [], fotos: [] };
  const fotos = await borrarEventos(db, retirar.map((f) => f.id));
  return { serverIds: retirar.map((f) => f.server_id), fotos };
}

/** Borra eventos sin enviar con sus tipos, vehículos y personas; devuelve las fotos que tenían. */
async function borrarEventos(db: LocalDb, ids: number[]): Promise<string[]> {
  const marcadores = ids.map(() => '?').join(', ');
  const fotos = await db.getAllAsync<{ foto_uri: string }>(
    `SELECT foto_uri FROM evento_vehiculos WHERE evento_id IN (${marcadores}) AND foto_uri IS NOT NULL
     UNION ALL
     SELECT foto_uri FROM evento_ciudadanos WHERE evento_id IN (${marcadores}) AND foto_uri IS NOT NULL`,
    ...ids,
    ...ids,
  );
  // Sin depender de ON DELETE CASCADE: la conexión no activa PRAGMA foreign_keys
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM evento_tipos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM evento_ciudadanos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM evento_vehiculos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM eventos WHERE id IN (${marcadores}) AND synced = 0`, ...ids);
  });
  return fotos.map((f) => f.foto_uri);
}

/**
 * Eventos de la sesión que la central ya tiene, aún abiertos aquí, con cambios que no le han llegado (se
 * editaron sin señal o el envío falló). Devuelve su localId y la versión (updated_at) que se envía.
 */
export async function eventosConCambiosPendientes(db: LocalDb, sesion: SesionEvento): Promise<{ localId: number; version: string }[]> {
  const filas = await db.getAllAsync<{ id: number; updated_at: string | null }>(
    `SELECT id, updated_at FROM eventos
     WHERE agente_id = ? AND unidad_id = ? AND server_id IS NOT NULL AND synced = 0 AND cambios_pendientes = 1
       AND estado <> ${EstadoEventoValue.Completado}
     ORDER BY updated_at`,
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map((f) => ({ localId: f.id, version: f.updated_at ?? '' }));
}

/** Versión actual (updated_at) del evento, para saber si se editó mientras se enviaba. */
export async function versionEvento(db: LocalDb, localId: number): Promise<string> {
  const fila = await db.getFirstAsync<{ updated_at: string | null }>('SELECT updated_at FROM eventos WHERE id = ?', localId);
  return fila?.updated_at ?? '';
}

/**
 * La central recibió los cambios de esa versión. Si el agente volvió a editar mientras se enviaban, la marca
 * se conserva y se envía la versión nueva en el próximo intento.
 */
export async function marcarCambiosPublicados(db: LocalDb, localId: number, version: string) {
  await db.runAsync(
    "UPDATE eventos SET cambios_pendientes = 0, sync_error = NULL WHERE id = ? AND COALESCE(updated_at, '') = ?",
    localId,
    version,
  );
}

/** Días que un evento enviado se sigue viendo en "Enviados" antes de borrarse del teléfono. */
export const DIAS_CONSERVAR_ENVIADOS = 7;

/**
 * Borra del teléfono los eventos ya enviados (de cualquier sesión) que se cerraron hace más de
 * `dias` días: el centro ya los tiene y así "Enviados" no crece sin límite. Sus fotos se borraron
 * al enviarlos; se devuelven las que quedaran por si alguna no se pudo borrar entonces.
 */
export async function purgarEnviadosAntiguos(db: LocalDb, ahora: Date, dias = DIAS_CONSERVAR_ENVIADOS): Promise<string[]> {
  const limite = new Date(ahora.getTime() - dias * 24 * 60 * 60 * 1000).toISOString();
  const viejos = await db.getAllAsync<{ id: number }>(
    'SELECT id FROM eventos WHERE synced = 1 AND COALESCE(fecha_hora_completado_utc, fecha_hora_reporte_utc) < ?',
    limite,
  );
  return borrarEnviados(db, viejos.map((v) => v.id));
}

/**
 * Al cerrar sesión, ya confirmado que la sesión no tiene nada sin enviar: borra del teléfono todos sus
 * eventos (el centro ya los tiene). Solo toca los enviados; uno sin enviar nunca se borra aquí. Devuelve
 * las fotos que quedaran, para borrarlas.
 */
export async function borrarEventosEnviadosDeSesion(db: LocalDb, sesion: SesionEvento): Promise<string[]> {
  const filas = await db.getAllAsync<{ id: number }>(
    'SELECT id FROM eventos WHERE agente_id = ? AND unidad_id = ? AND synced = 1',
    sesion.agenteId,
    sesion.unidadId,
  );
  return borrarEnviados(db, filas.map((f) => f.id));
}

/** Borra eventos ya enviados con sus tipos, vehículos y personas; devuelve las fotos que tenían. */
async function borrarEnviados(db: LocalDb, ids: number[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const marcadores = ids.map(() => '?').join(', ');
  const fotos = await db.getAllAsync<{ foto_uri: string }>(
    `SELECT foto_uri FROM evento_vehiculos WHERE evento_id IN (${marcadores}) AND foto_uri IS NOT NULL
     UNION ALL
     SELECT foto_uri FROM evento_ciudadanos WHERE evento_id IN (${marcadores}) AND foto_uri IS NOT NULL`,
    ...ids,
    ...ids,
  );
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM evento_tipos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM evento_ciudadanos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM evento_vehiculos WHERE evento_id IN (${marcadores})`, ...ids);
    await db.runAsync(`DELETE FROM eventos WHERE id IN (${marcadores}) AND synced = 1`, ...ids);
  });
  return fotos.map((f) => f.foto_uri);
}

/**
 * Eventos sin enviar de otras sesiones (otro agente o unidad) que siguen en el teléfono, p. ej.
 * porque la sesión venció antes de enviarlos. Solo pueden enviarse iniciando sesión con esa unidad y agente.
 */
export async function pendientesDeOtrasSesiones(db: LocalDb, sesion: SesionEvento): Promise<(SesionEvento & { total: number })[]> {
  const filas = await db.getAllAsync<{ agente_id: number; unidad_id: number; total: number }>(
    `SELECT agente_id, unidad_id, COUNT(*) AS total FROM eventos
     WHERE synced = 0 AND NOT (agente_id = ? AND unidad_id = ?)
     GROUP BY agente_id, unidad_id`,
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map((f) => ({ agenteId: f.agente_id, unidadId: f.unidad_id, total: f.total }));
}

// ------------------------------------------------------------------ Lectura

/** Eventos de la sesión con ese estatus; más recientes primero. */
export async function listarEventosLocales(db: LocalDb, sesion: SesionEvento, estatus: EstatusLocal): Promise<EventoLocalListItem[]> {
  const eventos = await db.getAllAsync<EventoRow>(
    `${SELECT_EVENTO} WHERE e.agente_id = ? AND e.unidad_id = ? AND ${FILTRO_ESTATUS[estatus]}
     ORDER BY e.fecha_hora_reporte_utc DESC, e.id DESC`,
    sesion.agenteId,
    sesion.unidadId,
  );
  if (eventos.length === 0) return [];

  const ids = eventos.map((e) => e.id);
  const marcadores = ids.map(() => '?').join(', ');
  const tipos = await db.getAllAsync<{ evento_id: number; nombre: string | null; categoria: number | null }>(
    `SELECT evento_id, nombre, categoria FROM evento_tipos WHERE evento_id IN (${marcadores})`,
    ...ids,
  );
  const ciudadanos = await db.getAllAsync<CiudadanoRow>(
    `SELECT * FROM evento_ciudadanos WHERE evento_id IN (${marcadores}) ORDER BY id`,
    ...ids,
  );
  const vehiculos = await db.getAllAsync<VehiculoListadoRow>(
    `SELECT v.*, tv.nombre AS tipo_vehiculo, ma.nombre AS marca, mo.nombre AS modelo, co.nombre AS color
     FROM evento_vehiculos v
       LEFT JOIN cat_tipos_vehiculo tv ON tv.id = v.tipo_vehiculo_id
       LEFT JOIN cat_marcas ma ON ma.id = v.marca_id
       LEFT JOIN cat_modelos mo ON mo.id = v.modelo_id
       LEFT JOIN cat_colores co ON co.id = v.color_id
     WHERE v.evento_id IN (${marcadores}) ORDER BY v.id`,
    ...ids,
  );

  return eventos.map((e) => {
    const propios = tipos.filter((t) => t.evento_id === e.id);
    const personas = ciudadanos.filter((c) => c.evento_id === e.id);
    // Principal: el primer conductor (en un choque, el del primer vehículo); si no hay, la primera persona
    const principal = personas.find((c) => c.rol === RolCiudadanoValue.Conductor) ?? personas[0];
    const propiosVehiculos = vehiculos.filter((v) => v.evento_id === e.id);

    return {
      localId: e.id,
      serverId: e.server_id,
      estatus: estatusDe(e),
      estado: e.estado as EstadoEvento,
      tipos: propios.map((t) => t.nombre ?? 'Tipo de evento').sort(),
      categorias: [...new Set(propios.map((t) => t.categoria).filter((c): c is number => c != null))].sort() as CategoriaEvento[],
      ciudadanoPrincipal: principal ? nombrePersona(principal) : null,
      vehiculoDescripcion: propiosVehiculos[0] ? describirVehiculo(propiosVehiculos[0]) : null,
      totalVehiculos: propiosVehiculos.length,
      totalPersonas: personas.length,
      direccion: e.direccion,
      fechaHoraReporte: e.fecha_hora_reporte_utc,
      tipoCierreId: e.tipo_cierre_id,
      tipoCierre: e.tipo_cierre,
      agenteAtiendeId: e.agente_atiende_id,
      syncError: e.sync_error,
      envioRechazado: !!e.envio_rechazado,
    };
  });
}

/** El evento asignado (número del servidor) si ya está en el dispositivo sin enviar: su localId, o null. */
export async function localIdDeAsignado(db: LocalDb, sesion: SesionEvento, serverId: number): Promise<number | null> {
  const fila = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM eventos WHERE agente_id = ? AND unidad_id = ? AND server_id = ? AND synced = 0',
    sesion.agenteId,
    sesion.unidadId,
    serverId,
  );
  return fila?.id ?? null;
}

/** Números del servidor de los asignados que ya están en el dispositivo sin enviar (se listan como locales). */
export async function asignadosEnDispositivo(db: LocalDb, sesion: SesionEvento): Promise<number[]> {
  const filas = await db.getAllAsync<{ server_id: number }>(
    'SELECT server_id FROM eventos WHERE agente_id = ? AND unidad_id = ? AND server_id IS NOT NULL AND synced = 0',
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map((f) => f.server_id);
}

/**
 * Agentes de la sesión que atienden algún evento en curso del dispositivo (agente_atiende_id null =
 * el de la sesión). Se envían con la posición para que el call center no les asigne otro evento.
 */
export async function agentesConEventoEnCurso(db: LocalDb, sesion: SesionEvento): Promise<number[]> {
  const filas = await db.getAllAsync<{ agente: number }>(
    `SELECT DISTINCT COALESCE(agente_atiende_id, agente_id) AS agente FROM eventos
     WHERE agente_id = ? AND unidad_id = ? AND ${FILTRO_ESTATUS.en_curso}`,
    sesion.agenteId,
    sesion.unidadId,
  );
  return filas.map((f) => f.agente);
}

/** Cuántos eventos de la sesión hay en cada estatus (para las pestañas del listado). */
export async function contarEventosLocales(db: LocalDb, sesion: SesionEvento): Promise<Record<EstatusLocal, number>> {
  const filas = await db.getAllAsync<{ synced: number; estado: number; total: number }>(
    'SELECT synced, estado, COUNT(*) AS total FROM eventos WHERE agente_id = ? AND unidad_id = ? GROUP BY synced, estado',
    sesion.agenteId,
    sesion.unidadId,
  );
  const conteo: Record<EstatusLocal, number> = { en_curso: 0, por_enviar: 0, enviado: 0 };
  for (const fila of filas) conteo[estatusDe(fila)] += fila.total;
  return conteo;
}

/** Evento completo de la sesión, listo para el formulario de edición o para enviarse. */
export async function obtenerEventoLocal(db: LocalDb, localId: number, sesion: SesionEvento): Promise<EventoLocal | null> {
  const e = await db.getFirstAsync<EventoRow>(
    `${SELECT_EVENTO} WHERE e.id = ? AND e.agente_id = ? AND e.unidad_id = ?`,
    localId,
    sesion.agenteId,
    sesion.unidadId,
  );
  if (!e) return null;

  const tipos = await db.getAllAsync<{ tipo_evento_id: number }>(
    'SELECT tipo_evento_id FROM evento_tipos WHERE evento_id = ? ORDER BY rowid',
    localId,
  );
  const ciudadanos = await db.getAllAsync<CiudadanoRow>('SELECT * FROM evento_ciudadanos WHERE evento_id = ? ORDER BY id', localId);
  const vehiculos = await db.getAllAsync<VehiculoRow>('SELECT * FROM evento_vehiculos WHERE evento_id = ? ORDER BY id', localId);
  const clavePorId = new Map(vehiculos.map((v) => [v.id, v.clave]));
  const vehiculosForm = vehiculos.map(aVehiculo);
  const involucrados = ciudadanos.map((c) => aInvolucrado(c, c.vehiculo_id ? (clavePorId.get(c.vehiculo_id) ?? null) : null));
  // evento_tipos guarda la unión: "otros tipos del lugar" son los que no tiene ningún vehículo ni persona
  const asignados = new Set([...vehiculosForm, ...involucrados].flatMap((x) => x.tipoEventoIds));

  return {
    localId: e.id,
    serverId: e.server_id,
    estatus: estatusDe(e),
    estado: e.estado as EstadoEvento,
    tipoCierreId: e.tipo_cierre_id,
    tipoCierre: e.tipo_cierre,
    fechaHoraCompletado: e.fecha_hora_completado_utc,
    syncError: e.sync_error,
    form: {
      requestId: e.request_id,
      fechaHoraLlegada: e.fecha_hora_llegada_utc ?? e.fecha_hora_reporte_utc,
      ubicacion: { latitud: e.latitud, longitud: e.longitud, precisionMetros: null },
      provinciaId: e.provincia_id,
      municipioId: e.municipio_id,
      tipoEventoIds: tipos.map((t) => t.tipo_evento_id).filter((id) => !asignados.has(id)),
      direccion: e.direccion ?? '',
      comentario: e.comentario ?? '',
      agenteAtiendeId: e.agente_atiende_id,
      vehiculos: vehiculosForm,
      involucrados,
    },
  };
}

/** Lo que se envía a la API: el evento con su llegada y su cierre. */
export function toRequestDeEnvio(evento: EventoLocal): RegistrarEventoRequest {
  if (evento.estado !== EstadoEventoValue.Completado || evento.tipoCierreId == null || !evento.fechaHoraCompletado) {
    throw new Error('Seleccione el tipo de cierre antes de enviar el evento.');
  }
  return {
    ...toRegistrarEventoRequest(evento.form),
    fechaHoraCompletadoUtc: evento.fechaHoraCompletado,
    tipoCierreId: evento.tipoCierreId,
  };
}

// ------------------------------------------------------------------ Conversión

function aVehiculo(v: VehiculoRow): VehiculoForm {
  return {
    key: v.clave,
    placa: v.placa ?? '',
    placaNoEstandar: !!v.placa_no_estandar,
    tipoVehiculoId: v.tipo_vehiculo_id,
    marcaId: v.marca_id,
    marcaTexto: v.marca_texto ?? '',
    modeloId: v.modelo_id,
    modeloTexto: v.modelo_texto ?? '',
    colorId: v.color_id,
    colorTexto: v.color_texto ?? '',
    origen: null,
    tipoEventoIds: idsDeJson(v.tipo_evento_ids),
    fotoPlaca: fotoDeFila(v),
  };
}

function aInvolucrado(c: CiudadanoRow, vehiculoKey: string | null): InvolucradoForm {
  return {
    key: `local-${c.id}`,
    rol: (c.rol as RolCiudadano) ?? RolCiudadanoValue.Otro,
    identificacion: c.identificacion ?? '',
    nombre: c.nombre ?? '',
    apellido: c.apellido ?? '',
    sexo: (c.sexo as Sexo) ?? SexoValue.NoIndicado,
    edad: c.edad != null ? String(c.edad) : '',
    telefono: c.telefono ?? '',
    nacionalidadId: c.nacionalidad_id,
    origen: null,
    vehiculoKey,
    tipoEventoIds: idsDeJson(c.tipo_evento_ids),
    fotoIdentificacion: fotoDeFila(c),
  };
}

function fotoDeFila(fila: { foto_uri: string | null; foto_request_id: string | null }): FotoEvidencia | null {
  return fila.foto_uri && fila.foto_request_id ? { uri: fila.foto_uri, requestId: fila.foto_request_id } : null;
}

/** Ids guardados como arreglo JSON; vacío si la columna no es un arreglo de números. */
function idsDeJson(valor: string | null | undefined): number[] {
  try {
    const ids: unknown = JSON.parse(valor ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id) && id > 0) : [];
  } catch {
    return [];
  }
}

function nombrePersona(c: CiudadanoRow): string {
  return texto(`${c.nombre ?? ''} ${c.apellido ?? ''}`) ?? c.identificacion ?? 'Persona no identificada';
}

/** Como CatalogoVehiculo.Describir en la API: nombre del catálogo o, si no estaba en él, el texto libre. */
function describirVehiculo(c: VehiculoListadoRow): string {
  const marca = c.marca_id ? c.marca : c.marca_texto;
  const modelo = c.modelo_id ? c.modelo : c.modelo_texto;
  const color = c.color_id ? c.color : c.color_texto;
  const marcaModelo = texto(`${marca ?? ''} ${modelo ?? ''}`);
  return [marcaModelo ?? c.tipo_vehiculo, color, c.placa ?? 'Sin placa'].filter(Boolean).join(' · ');
}
