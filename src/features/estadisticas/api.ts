import { apiRequest } from '@/lib/api-client';

import type { Alcance, EstadisticasEventos, Resumen, TramoEstadistica, UnidadEstadistica, ZonaEstadistica } from './types';

/**
 * GET /api/estadisticas/eventos — eventos atendidos en el rango (días operativos, YYYY-MM-DD,
 * máximo 366 días). La API limita el resultado al alcance de la denominación de la unidad.
 */
export async function getEstadisticasEventos(token: string, desde: string, hasta: string, signal?: AbortSignal) {
  const datos = await apiRequest<EstadisticasEventos>('/estadisticas/eventos', { token, query: { desde, hasta }, signal });
  return normalizarEstadisticas(datos);
}

/**
 * Garantiza que las listas existan aunque la API omita un campo o cambie de forma (versión de la
 * app distinta a la de la API): un `undefined.map()` al dibujar cerraría la app en un build de release.
 */
const lista = <T>(valor: T[] | null | undefined): T[] => (Array.isArray(valor) ? valor : []);

const normalizarResumen = (resumen: Partial<Resumen> | null | undefined): Resumen => ({
  ...(resumen as Resumen),
  totalEventos: resumen?.totalEventos ?? 0,
  porCategoria: lista(resumen?.porCategoria),
  porTipo: lista(resumen?.porTipo),
});

const normalizarUnidad = (u: UnidadEstadistica): UnidadEstadistica => ({ ...u, resumen: normalizarResumen(u.resumen) });

const normalizarTramo = (t: TramoEstadistica): TramoEstadistica => ({
  ...t,
  resumen: normalizarResumen(t.resumen),
  unidades: lista(t.unidades).map(normalizarUnidad),
});

const normalizarZona = (z: ZonaEstadistica): ZonaEstadistica => ({
  ...z,
  resumen: normalizarResumen(z.resumen),
  tramos: lista(z.tramos).map(normalizarTramo),
});

const normalizarAlcance = (alcance: Partial<Alcance> | null | undefined): Alcance => ({
  jerarquia: alcance?.jerarquia ?? null,
  denominacionId: alcance?.denominacionId ?? null,
  denominacion: alcance?.denominacion ?? null,
  regionesMacro: lista(alcance?.regionesMacro),
  zonas: lista(alcance?.zonas),
  tramos: lista(alcance?.tramos),
});

export function normalizarEstadisticas(datos: EstadisticasEventos | null): EstadisticasEventos {
  return {
    ...(datos as EstadisticasEventos),
    alcance: normalizarAlcance(datos?.alcance),
    resumen: normalizarResumen(datos?.resumen),
    zonas: lista(datos?.zonas).map(normalizarZona),
  };
}
