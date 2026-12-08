import { detieneLoteDeEnvio, enviarEventoLocal } from './enviar-evento';
import { porEnviarAutomatico, type LocalDb, type SesionEvento } from './eventos-local';

/**
 * Regla de negocio: los eventos cerrados que siguen en el teléfono sin enviar se envían solos, y si no se
 * pudo (sin red, timeout, API caída) se reintenta cada cierto intervalo. El intervalo lo fija la API
 * (AppMovil:EnvioAutomaticoEventosMinutos) y llega en el token de la sesión; este es el valor si no lo trae.
 */
const MINUTOS_POR_DEFECTO = 10;
/** Mismos límites que valida la API (AppMovilOptions). */
const MINUTOS_MIN = 1;
const MINUTOS_MAX = 720;

/** Intervalo (ms) de la sesión: el del token, dentro de los límites, o 10 min si no lo trae. */
export function intervaloEnvioAutomaticoMs(sesion: { envioAutomaticoEventosMinutos: number | null } | null | undefined): number {
  const minutos = sesion?.envioAutomaticoEventosMinutos ?? MINUTOS_POR_DEFECTO;
  return Math.min(MINUTOS_MAX, Math.max(MINUTOS_MIN, minutos)) * 60 * 1000;
}

/** Hora (ms) del último intento automático, de la pantalla de inicio o de la tarea en segundo plano. */
let ultimoIntento = 0;
let enCurso = false;

/** La pantalla de inicio acaba de intentar el envío: la tarea en segundo plano espera el intervalo completo. */
export function registrarIntentoAutomatico(ahora = Date.now()): void {
  ultimoIntento = ahora;
}

/**
 * Para la tarea en segundo plano: si pasó el intervalo desde el último intento, envía uno por uno los
 * eventos cerrados de la sesión que la API no rechazó (los en curso no: los cierra el agente). Se detiene
 * al primer fallo de red o de sesión. Devuelve cuántos llegaron.
 */
export async function enviarPorEnviarSiCorresponde(db: LocalDb, token: string, sesion: SesionEvento, intervaloMs: number): Promise<number> {
  if (enCurso || Date.now() - ultimoIntento < intervaloMs) return 0;
  enCurso = true;
  registrarIntentoAutomatico();
  try {
    let enviados = 0;
    for (const localId of await porEnviarAutomatico(db, sesion)) {
      try {
        await enviarEventoLocal(db, token, sesion, localId);
        enviados++;
      } catch (error) {
        // El motivo quedó en el evento (y si fue un rechazo, ya no se reintenta solo)
        if (detieneLoteDeEnvio(error)) break;
      }
    }
    return enviados;
  } finally {
    enCurso = false;
  }
}
