import { borrarFoto, fotoExiste, type FotoEvidencia } from '@/features/scan/fotos';
import { ApiError, NETWORK_ERROR_STATUS } from '@/lib/api-client';

import { actualizarEvento, getEventoDetalle, registrarEvento, subirEvidencia } from '../api';
import { traspasarEvento } from '../asignados/api';
import { toRegistrarEventoRequest } from '../form/evento-form';
import { EstadoEventoValue, TipoEvidenciaValue, type RegistrarEventoResult, type TipoEvidencia } from '../types';
import {
  asignarServerId,
  eventosConCambiosPendientes,
  marcarCambiosPublicados,
  marcarEnviado,
  obtenerEventoLocal,
  registrarErrorEnvio,
  toRequestDeEnvio,
  versionEvento,
  type EventoLocal,
  type LocalDb,
  type SesionEvento,
} from './eventos-local';

type FotoPorSubir = { foto: FotoEvidencia; tipo: TipoEvidencia; ciudadanoId?: number; vehiculoId?: number };

/**
 * Envía a la API un evento cerrado en el dispositivo y luego sus fotos (placa, cédula) como
 * evidencias. Uno registrado por el agente se crea (POST); uno asignado por el call center (ya tiene
 * número en el servidor) se completa con lo que se editó aquí (PUT). Es seguro reintentarlo: el requestId hace que la API devuelva el mismo evento si ya lo
 * había recibido (p. ej. se cortó la señal antes de llegar la respuesta) y cada foto tiene el suyo,
 * así que no se duplican. El evento queda "enviado" solo cuando subieron todas sus fotos; si algo
 * falla, el motivo queda guardado en el evento para mostrarlo en el listado.
 */
export function enviarEventoLocal(
  db: LocalDb,
  token: string,
  sesion: SesionEvento,
  localId: number,
): Promise<RegistrarEventoResult> {
  // Un mismo evento no se envía dos veces a la vez (botón y lote o reintento automático): quien
  // llega tarde espera el envío en curso, así no se borran fotos que el otro está subiendo
  const enCurso = enviosEnCurso.get(localId);
  if (enCurso) return enCurso;
  const envio = enviar(db, token, sesion, localId).finally(() => enviosEnCurso.delete(localId));
  enviosEnCurso.set(localId, envio);
  return envio;
}

const enviosEnCurso = new Map<number, Promise<RegistrarEventoResult>>();

async function enviar(db: LocalDb, token: string, sesion: SesionEvento, localId: number): Promise<RegistrarEventoResult> {
  const evento = await obtenerEventoLocal(db, localId, sesion);
  if (!evento) throw new Error('El evento no existe en este dispositivo.');
  if (evento.estatus === 'enviado') return { id: evento.serverId!, esDuplicado: true };

  const request = toRequestDeEnvio(evento);

  try {
    let resultado: RegistrarEventoResult;
    if (evento.serverId != null) resultado = await actualizarEvento(token, evento.serverId, request);
    else {
      resultado = await registrarEvento(token, request);
      await asignarServerId(db, localId, resultado.id);
    }
    const fotos = fotosPorSubir(evento, resultado);
    await subirFotos(token, resultado.id, fotos);
    await marcarEnviado(db, localId, resultado.id);
    // Ya están en la API: se liberan del teléfono
    fotos.forEach((f) => borrarFoto(f.foto.uri));
    return resultado;
  } catch (error) {
    // Un rechazo de la API no se arregla reintentando: el envío automático lo deja de intentar
    const rechazado = esRechazoDefinitivo(error);
    const mensaje = describirError(error);
    await registrarErrorEnvio(db, localId, rechazado ? `${mensaje}
No se reenviará solo: revíselo y envíelo de nuevo.` : mensaje, rechazado);
    throw error;
  }
}

/** El ApiError del fallo, también cuando vino envuelto (p. ej. al subir una foto). */
function apiErrorDe(error: unknown): ApiError | null {
  if (error instanceof ApiError) return error;
  if (error instanceof Error && error.cause instanceof ApiError) return error.cause;
  return null;
}

/**
 * La API rechazó el envío con un 4xx que reintentar no arregla (validación, permiso, no encontrado,
 * conflicto). No cuentan: 401 (la sesión terminó: es de la sesión, no del evento), 408, 425 y 429 (pasajeros).
 * Sin red, timeout o 5xx tampoco: se reintentan.
 */
export function esRechazoDefinitivo(error: unknown): boolean {
  const status = apiErrorDe(error)?.status;
  return status != null && status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
}

/** Tras este fallo no vale la pena seguir con los demás eventos del lote: no hay red o la sesión terminó. */
export function detieneLoteDeEnvio(error: unknown): boolean {
  const status = apiErrorDe(error)?.status;
  return status === NETWORK_ERROR_STATUS || status === 401;
}

/**
 * Fotos del evento con la persona o el vehículo al que pertenecen en la API (mismo orden que el
 * request). Con una API que no devuelve esos Ids, la foto se sube igual, asociada solo al evento.
 * Una foto que ya no está en el teléfono (borrada por el sistema) no se puede enviar y se omite.
 */
function fotosPorSubir(evento: EventoLocal, resultado: RegistrarEventoResult): FotoPorSubir[] {
  const fotos: FotoPorSubir[] = [];
  evento.form.vehiculos.forEach((v, i) => {
    if (v.fotoPlaca && fotoExiste(v.fotoPlaca.uri))
      fotos.push({ foto: v.fotoPlaca, tipo: TipoEvidenciaValue.FotoPlaca, vehiculoId: resultado.vehiculoIds?.[i] });
  });
  evento.form.involucrados.forEach((c, i) => {
    if (c.fotoIdentificacion && fotoExiste(c.fotoIdentificacion.uri))
      fotos.push({ foto: c.fotoIdentificacion, tipo: TipoEvidenciaValue.FotoCedula, ciudadanoId: resultado.ciudadanoIds?.[i] });
  });
  return fotos;
}

/** Una por una (con mala señal, varias a la vez compiten por el ancho de banda). */
async function subirFotos(token: string, eventoId: number, fotos: FotoPorSubir[]) {
  for (const [i, f] of fotos.entries()) {
    try {
      await subirEvidencia(token, eventoId, {
        tipo: f.tipo,
        uri: f.foto.uri,
        requestId: f.foto.requestId,
        ciudadanoId: f.ciudadanoId,
        vehiculoId: f.vehiculoId,
      });
    } catch (error) {
      const faltan = fotos.length - i;
      const detalle = error instanceof Error ? ` (${error.message})` : '';
      throw new Error(
        `El evento se registró, pero ${faltan === 1 ? 'falta 1 foto' : `faltan ${faltan} fotos`} por enviar${detalle}. Vuelva a enviarlo para completarlo.`,
        { cause: error },
      );
    }
  }
}

/** Rol de la unidad principal en EventoDetalle.unidades. */
const ROL_PRINCIPAL = 1;

/**
 * Para un evento cerrado en el teléfono que ya no sale entre los asignados: true solo si el servidor
 * confirma que este envío ya no sirve (lo anuló el centro, lo completó otro o pasó a otra unidad).
 * Si lo completó este mismo envío (mismo requestId) o no se pudo consultar, se conserva.
 */
export async function cerradoYaNoSeEnvia(token: string, unidadId: number, serverId: number, requestId: string): Promise<boolean> {
  try {
    const evento = await getEventoDetalle(token, serverId);
    if (!evento.isActive) return true;
    if (evento.estado === EstadoEventoValue.Completado) return evento.requestId?.toLowerCase() !== requestId.toLowerCase();
    return !evento.unidades.some((u) => u.unidadId === unidadId && u.rol === ROL_PRINCIPAL);
  } catch (error) {
    // 404: la unidad ya no participa en el evento
    return error instanceof ApiError && error.status === 404;
  }
}

/** Mensaje para el agente: sin red se reintenta luego; un rechazo de la API dice qué corregir. */
export function describirError(error: unknown): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : 'No se pudo enviar el evento.';
  if (error.status === NETWORK_ERROR_STATUS) return `${error.message} El evento sigue guardado en el dispositivo.`;
  return [error.message, ...Object.values(error.errors ?? {}).flat()].join('\n');
}

// ------------------------------------------------------------------ Cambios de un evento publicado

const publicacionesEnCurso = new Map<number, Promise<boolean>>();

/**
 * Envía a la central lo editado en un evento que ya tiene (publicado con el reporte rápido o asignado), sin
 * cerrarlo: PUT con los datos completos, sin fotos (esas van con el cierre). Así la central y la ambulancia
 * ven las personas y vehículos identificados mientras el evento sigue abierto. Devuelve true si llegó; sin
 * señal devuelve false y el cambio queda marcado para el próximo intento. Un rechazo de la API (p. ej. el
 * evento pasó a otra unidad) queda en el evento como error y se lanza.
 */
export function publicarCambios(db: LocalDb, token: string, sesion: SesionEvento, localId: number): Promise<boolean> {
  const enCurso = publicacionesEnCurso.get(localId);
  if (enCurso) return enCurso;
  const envio = publicar(db, token, sesion, localId).finally(() => publicacionesEnCurso.delete(localId));
  publicacionesEnCurso.set(localId, envio);
  return envio;
}

async function publicar(db: LocalDb, token: string, sesion: SesionEvento, localId: number): Promise<boolean> {
  const evento = await obtenerEventoLocal(db, localId, sesion);
  if (!evento || evento.serverId == null || evento.estatus !== 'en_curso') return true;
  const version = await versionEvento(db, localId);
  try {
    await actualizarEvento(token, evento.serverId, toRegistrarEventoRequest(evento.form));
    await marcarCambiosPublicados(db, localId, version);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === NETWORK_ERROR_STATUS) return false;
    await registrarErrorEnvio(db, localId, `Los cambios no llegaron a la central: ${describirError(error)}`);
    throw error;
  }
}

/**
 * Entrega a la ambulancia (ya en el lugar) un evento que esta unidad registró en el teléfono: envía primero
 * lo registrado y sus fotos (sin cerrarlo), luego la central traspasa el evento a la ambulancia y aquí queda
 * como enviado. La ambulancia lo cierra; esta unidad queda libre.
 */
export async function entregarEvento(db: LocalDb, token: string, sesion: SesionEvento, localId: number, unidadId: number) {
  const evento = await obtenerEventoLocal(db, localId, sesion);
  if (!evento || evento.serverId == null) throw new Error('La central aún no tiene este evento: envíelo antes de entregarlo.');
  if (evento.estatus === 'enviado') return;
  const resultado = await actualizarEvento(token, evento.serverId, toRegistrarEventoRequest(evento.form));
  const fotos = fotosPorSubir(evento, resultado);
  await subirFotos(token, evento.serverId, fotos);
  await traspasarEvento(token, evento.serverId, unidadId);
  await marcarEnviado(db, localId, evento.serverId);
  fotos.forEach((f) => borrarFoto(f.foto.uri));
}

/** Todos los eventos con cambios sin enviar (al recuperar la señal y en cada reintento). Devuelve cuántos llegaron. */
export async function publicarCambiosPendientes(db: LocalDb, token: string, sesion: SesionEvento): Promise<number> {
  let enviados = 0;
  for (const { localId } of await eventosConCambiosPendientes(db, sesion)) {
    try {
      if (await publicarCambios(db, token, sesion, localId)) enviados++;
      else break; // sin señal: no se insiste con los demás
    } catch {
      // El motivo quedó en el evento; se sigue con los otros
    }
  }
  return enviados;
}
