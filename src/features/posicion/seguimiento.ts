import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import type * as SQLite from 'expo-sqlite';
import * as TaskManager from 'expo-task-manager';

import { TOKEN_KEY } from '@/features/auth/session-store';
import { enviarPorEnviarSiCorresponde, intervaloEnvioAutomaticoMs } from '@/features/events/local/envio-automatico';
import { agentesConEventoEnCurso } from '@/features/events/local/eventos-local';
import { mostrarAlerta } from '@/features/notificaciones/alertas';
import { ApiError } from '@/lib/api-client';
import { abrirBaseLocal } from '@/lib/db/base-local';
import { leerSesionMovil } from '@/lib/jwt';
import { secureStorage } from '@/lib/storage';

import { actualizarOcupacion, reportarPosicion, type AvisoPendiente } from './api';

/**
 * Seguimiento de la unidad mientras hay sesión: la app envía su posición al servidor cada ~30 s
 * para el mapa de unidades del front desk (GET /unidades/posiciones).
 *
 * - Con permiso de ubicación "Todo el tiempo": tarea de ubicación en segundo plano
 *   (expo-task-manager). En Android corre como servicio en primer plano, con su notificación fija,
 *   así sigue enviando con la pantalla bloqueada o con otra app abierta.
 * - Solo "Mientras se usa la app" (o en web): se envía mientras la app está abierta.
 *
 * Sin conexión simplemente no se envía: solo interesa la posición más reciente, no un historial.
 *
 * La tarea en segundo plano también envía los eventos cerrados que quedaron en el teléfono (cada tanto
 * como diga el token de la sesión, ver features/events/local/envio-automatico.ts) mientras la app no está al frente; al frente lo hace la
 * pantalla de inicio.
 *
 * Además, el servidor responde cada envío con los avisos de la central que la unidad no ha confirmado:
 * con la app en segundo plano (SignalR desconectado) la tarea los muestra como alerta, así el agente se
 * entera de un evento asignado en ~30 s aunque tenga la pantalla bloqueada.
 */

export const TAREA_UBICACION = 'sigav-ubicacion-unidad';

/** Cada cuánto se pide la ubicación. El servidor considera la unidad "sin señal" a los 2 min. */
const INTERVALO_MS = 30_000;
/** iOS puede entregar lecturas cada segundo en movimiento: se envía como mucho una cada 25 s. */
const ENVIO_MINIMO_MS = 25_000;
/** Lecturas con más incertidumbre (p. ej. solo por red celular) no se envían. */
const PRECISION_MAXIMA_M = 100;

export type ModoSeguimiento =
  /** Sin sesión. */
  | 'inactivo'
  /** Envía aunque la app esté en segundo plano o la pantalla bloqueada. */
  | 'segundo_plano'
  /** Solo envía con la app abierta (no hay permiso "Todo el tiempo"). */
  | 'primer_plano'
  /** El agente no dio permiso de ubicación. */
  | 'sin_permiso'
  /** El servidor rechazó los envíos (unidad no disponible, otro agente la opera). */
  | 'detenido';

export type EstadoSeguimiento = {
  modo: ModoSeguimiento;
  /** Motivo, para 'detenido'. */
  mensaje?: string;
  /** Hora (ms) del último envío aceptado. */
  ultimoEnvio?: number;
  /** Se puede pedir el permiso que falta desde la app; si no, hay que ir a los ajustes. */
  puedePedirPermiso?: boolean;
};

// ------------------------------------------------ Estado observable

let estado: EstadoSeguimiento = { modo: 'inactivo' };
const suscriptores = new Set<() => void>();

function actualizar(cambios: Partial<EstadoSeguimiento> & Pick<EstadoSeguimiento, 'modo'>) {
  estado = { ...cambios };
  suscriptores.forEach((s) => s());
}

function registrarEnvio(momento: number) {
  estado = { ...estado, ultimoEnvio: momento };
  suscriptores.forEach((s) => s());
}

export function useSeguimiento(): EstadoSeguimiento {
  return useSyncExternalStore(
    (suscriptor) => {
      suscriptores.add(suscriptor);
      return () => suscriptores.delete(suscriptor);
    },
    () => estado,
  );
}

// ------------------------------------------------ Envío

let tokenActual: string | null = null;
let ultimoEnvio = 0;
let enviando = false;
let vigilancia: Location.LocationSubscription | null = null;
/** Última lectura enviada: con ella se reporta un cambio de ocupación sin esperar al GPS. */
let ultimaLectura: Location.LocationObject | null = null;

/**
 * Ocupación que el servidor ya conoce (ids ordenados): solo se informa cuando cambia, así recargar la
 * pantalla de inicio no gasta envíos. null = no se sabe (al iniciar o tras un error).
 */
let ocupacionInformada: string | null = null;
/** Los envíos de ocupación van de a uno y en orden: el último estado es el que queda en el servidor. */
let colaOcupacion: Promise<void> = Promise.resolve();
let reintentoOcupacion: ReturnType<typeof setTimeout> | null = null;
/** Sin red o con el servidor caído, se reintenta pronto: el call center podría asignar a un agente ocupado. */
const REINTENTO_OCUPACION_MS = 15_000;

const claveOcupacion = (agentes: number[]) => [...agentes].sort((a, b) => a - b).join(',');

/** Mientras siga sin confirmarse, el aviso se repite cada tanto (el acuse lo envía la app al abrirla). */
const REPETIR_AVISO_MS = 3 * 60_000;
/** Aviso (evento + hora en que la central avisó) → cuándo se mostró por última vez. */
const avisosMostrados = new Map<string, number>();

/**
 * Con la app al frente, los avisos llegan por SignalR y la pantalla de inicio envía el acuse: aquí solo
 * se alerta en segundo plano, una vez por aviso y de nuevo cada {@link REPETIR_AVISO_MS} sin confirmar.
 */
async function alertarPendientes(avisos: AvisoPendiente[]): Promise<void> {
  const clave = (a: AvisoPendiente) => `${a.eventoId}|${a.fechaHoraAvisadaUtc}`;
  const vigentes = new Set(avisos.map(clave));
  for (const c of avisosMostrados.keys()) if (!vigentes.has(c)) avisosMostrados.delete(c);
  if (AppState.currentState === 'active') return;

  const ahora = Date.now();
  for (const aviso of avisos) {
    const mostrado = avisosMostrados.get(clave(aviso));
    if (mostrado !== undefined && ahora - mostrado < REPETIR_AVISO_MS) continue;
    avisosMostrados.set(clave(aviso), ahora);
    await mostrarAlerta(aviso.titulo, aviso.mensaje, { tipo: aviso.tipo, eventoId: aviso.eventoId }).catch(() => false);
  }
}

// Conexión propia a la base del dispositivo: la tarea puede correr sin la app (ni su SQLiteProvider)
let db: Promise<SQLite.SQLiteDatabase> | null = null;

/**
 * Agentes de la sesión con algún evento en curso en el dispositivo, o undefined si no se pudo leer
 * (el servidor conserva entonces lo último que se le informó).
 */
async function agentesOcupados(token: string): Promise<number[] | undefined> {
  const sesion = leerSesionMovil(token);
  if (!sesion) return undefined;
  try {
    db ??= abrirBaseLocal();
    return await agentesConEventoEnCurso(await db, sesion);
  } catch {
    db = null;
    return undefined;
  }
}

/** Eventos cerrados sin enviar de la sesión: se envían si pasó el intervalo desde el último intento. */
async function enviarEventosPendientes(): Promise<void> {
  const token = tokenActual ?? (await secureStorage.getItem(TOKEN_KEY).catch(() => null));
  const sesion = token ? leerSesionMovil(token) : null;
  if (!token || !sesion) return;
  try {
    db ??= abrirBaseLocal();
    await enviarPorEnviarSiCorresponde(await db, token, sesion, intervaloEnvioAutomaticoMs(sesion));
  } catch {
    db = null;
  }
}

async function procesar(lecturas: Location.LocationObject[], forzar = false): Promise<void> {
  const lectura = lecturas.reduce<Location.LocationObject | null>((ultima, l) => (!ultima || l.timestamp > ultima.timestamp ? l : ultima), null);
  if (!lectura || enviando) return;
  if (lectura.coords.accuracy !== null && lectura.coords.accuracy > PRECISION_MAXIMA_M) return;
  if (!forzar && Date.now() - ultimoEnvio < ENVIO_MINIMO_MS) return;

  // Si Android relanzó la tarea sin la app abierta, el token se lee del almacenamiento
  const token = tokenActual ?? (await secureStorage.getItem(TOKEN_KEY).catch(() => null));
  if (!token) return;

  const { latitude, longitude, accuracy, heading, speed } = lectura.coords;
  enviando = true;
  try {
    const ocupados = await agentesOcupados(token);
    const respuesta = await reportarPosicion(token, {
      latitud: Number(latitude.toFixed(6)),
      longitud: Number(longitude.toFixed(6)),
      precisionMetros: accuracy ?? null,
      rumbo: heading !== null && heading >= 0 ? heading : null,
      velocidadKmh: speed !== null && speed >= 0 ? speed * 3.6 : null,
      fechaHoraGpsUtc: new Date(lectura.timestamp).toISOString(),
      agentesOcupados: ocupados,
    });
    if (ocupados) ocupacionInformada = claveOcupacion(ocupados);
    ultimaLectura = lectura;
    ultimoEnvio = Date.now();
    registrarEnvio(ultimoEnvio);
    await alertarPendientes(respuesta?.avisosPendientes ?? []);
  } catch (error) {
    if (!(error instanceof ApiError)) return;
    // 401: la sesión se cerró (el manejador de api-client ya lleva al login).
    // 403 / 409: la unidad ya no puede operar o la opera otro agente. Sin red o 5xx: se reintenta
    // con la próxima lectura.
    if (error.status === 401) await detenerSeguimiento();
    else if (error.status === 403 || error.status === 409) await detenerSeguimiento(error.message);
  } finally {
    enviando = false;
  }
}

// Las tareas se definen al cargar el módulo (lo importa app/_layout.tsx), antes de que el sistema
// pueda entregar lecturas a una app relanzada en segundo plano.
if (Platform.OS !== 'web') {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TAREA_UBICACION, async ({ data, error }) => {
    if (error || !data?.locations?.length) return;
    await procesar(data.locations);
    // Con la app al frente los envía la pantalla de inicio (con avisos al agente)
    if (AppState.currentState !== 'active') await enviarEventosPendientes();
  });
}

// ------------------------------------------------ Inicio y fin

const OPCIONES: Location.LocationTaskOptions = {
  accuracy: Location.Accuracy.High,
  timeInterval: INTERVALO_MS,
  // 0: también se reporta la unidad detenida (si no, a los 2 min saldría "sin señal")
  distanceInterval: 0,
  // iOS
  activityType: Location.ActivityType.AutomotiveNavigation,
  pausesUpdatesAutomatically: false,
  showsBackgroundLocationIndicator: true,
  // Android: notificación fija mientras se comparte la ubicación
  foregroundService: {
    notificationTitle: 'SiGAV',
    notificationBody: 'Compartiendo la ubicación de la unidad durante el turno.',
    notificationColor: '#05539B',
    killServiceOnDestroy: false,
  },
};

async function tareaIniciada(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  return Location.hasStartedLocationUpdatesAsync(TAREA_UBICACION).catch(() => false);
}

async function iniciarVigilancia(): Promise<void> {
  if (vigilancia) return;
  vigilancia = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: INTERVALO_MS, distanceInterval: 0 },
    (lectura) => void procesar([lectura]),
  );
}

function detenerVigilancia(): void {
  vigilancia?.remove();
  vigilancia = null;
}

/**
 * Empieza a enviar la posición con el token de la sesión. Si ya estaba enviando, solo cambia el
 * token. Pide el permiso de ubicación "mientras se usa" si falta; el de "todo el tiempo" se pide
 * aparte con {@link pedirPermisoSegundoPlano}, después de explicar para qué es.
 */
export async function iniciarSeguimiento(token: string): Promise<void> {
  const tokenAnterior = tokenActual;
  tokenActual = token;
  if (tokenAnterior !== token) {
    ultimoEnvio = 0;
    ocupacionInformada = null;
  }

  try {
    const primerPlano = await Location.requestForegroundPermissionsAsync();
    if (!primerPlano.granted) {
      detenerVigilancia();
      actualizar({ modo: 'sin_permiso', puedePedirPermiso: primerPlano.canAskAgain });
      return;
    }

    const segundoPlano =
      Platform.OS === 'web' ? null : await Location.getBackgroundPermissionsAsync().catch(() => null);
    if (segundoPlano?.granted && (await TaskManager.isAvailableAsync())) {
      detenerVigilancia();
      if (!(await tareaIniciada())) await Location.startLocationUpdatesAsync(TAREA_UBICACION, OPCIONES);
      actualizar({ modo: 'segundo_plano', ultimoEnvio: ultimoEnvio || undefined });
      return;
    }

    await iniciarVigilancia();
    actualizar({
      modo: 'primer_plano',
      ultimoEnvio: ultimoEnvio || undefined,
      puedePedirPermiso: Platform.OS !== 'web' && (segundoPlano?.canAskAgain ?? false),
    });
  } catch {
    // Servicios de ubicación apagados u otro error del sistema
    actualizar({ modo: 'sin_permiso', puedePedirPermiso: false });
  }
}

/** Pide "Permitir todo el tiempo" y, si lo da, pasa a enviar en segundo plano. */
export async function pedirPermisoSegundoPlano(): Promise<boolean> {
  if (Platform.OS === 'web' || !tokenActual) return false;
  const primerPlano = await Location.requestForegroundPermissionsAsync();
  if (!primerPlano.granted) {
    actualizar({ modo: 'sin_permiso', puedePedirPermiso: primerPlano.canAskAgain });
    return false;
  }
  const segundoPlano = await Location.requestBackgroundPermissionsAsync();
  await iniciarSeguimiento(tokenActual);
  return segundoPlano.granted;
}

/**
 * Los eventos en curso del dispositivo pudieron cambiar (se registró, cerró o envió uno): si cambió qué
 * agentes están ocupados, se informa de inmediato y sin GPS (PUT /unidades/ocupacion). Sin red se reintenta
 * a los {@link REINTENTO_OCUPACION_MS}; un servidor anterior al endpoint la recibe con la última lectura.
 */
export function reportarOcupacion(): void {
  if (reintentoOcupacion) clearTimeout(reintentoOcupacion);
  reintentoOcupacion = null;
  colaOcupacion = colaOcupacion.then(informarOcupacion, informarOcupacion);
}

async function informarOcupacion(): Promise<void> {
  const token = tokenActual;
  if (!token) return;
  const ocupados = await agentesOcupados(token);
  if (!ocupados || tokenActual !== token) return;
  const clave = claveOcupacion(ocupados);
  if (clave === ocupacionInformada) return;

  try {
    await actualizarOcupacion(token, ocupados);
    if (tokenActual === token) ocupacionInformada = clave;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await detenerSeguimiento();
      return;
    }
    if (error instanceof ApiError && error.status === 404) {
      // Servidor sin el endpoint: va con la posición (el servidor toma la ocupación aunque la lectura se repita)
      if (ultimaLectura) await procesar([ultimaLectura], true);
      return;
    }
    if (tokenActual === token) reintentoOcupacion = setTimeout(reportarOcupacion, REINTENTO_OCUPACION_MS);
  }
}

/** Deja de enviar (al cerrar sesión o si el servidor rechaza los envíos, con su motivo). */
export async function detenerSeguimiento(mensaje?: string): Promise<void> {
  tokenActual = null;
  ultimoEnvio = 0;
  ultimaLectura = null;
  ocupacionInformada = null;
  if (reintentoOcupacion) clearTimeout(reintentoOcupacion);
  reintentoOcupacion = null;
  detenerVigilancia();
  if (await tareaIniciada()) await Location.stopLocationUpdatesAsync(TAREA_UBICACION).catch(() => {});
  actualizar(mensaje ? { modo: 'detenido', mensaje } : { modo: 'inactivo' });
}
