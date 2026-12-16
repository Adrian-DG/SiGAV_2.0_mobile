import * as Location from 'expo-location';
import { Platform } from 'react-native';

import type { LocalDb } from '@/features/events/local/eventos-local';
import { apiRequest } from '@/lib/api-client';

import { municipioDeLugar } from './local/catalogos-local';

/** Mirrors Application/Features/Catalogos/GetMunicipioPorUbicacion.cs MunicipioUbicacionViewModel. */
type MunicipioUbicacion = {
  municipioId: number;
  municipio: string;
  provinciaId: number;
  provincia: string;
  aproximado: boolean;
};

/** `aproximado`: el punto quedó fuera de todo límite (costa, borde) y es el municipio más cercano. */
export type MunicipioSugerido = { provinciaId: number; municipioId: number; aproximado: boolean };

/** Con mala señal no se espera: el agente puede elegirlo a mano. */
const TIMEOUT_MS = 6_000;

/**
 * Municipio en que cae la ubicación del GPS, solo si está en el catálogo del dispositivo.
 *
 * Primero los límites oficiales que tiene el servidor (GET /catalogos/municipios/ubicacion). Si el servidor
 * responde que no hay municipio (fuera del país), no se adivina. Sin conexión o con un servidor que aún no
 * tiene el endpoint, se usa el geocodificador del teléfono, que compara nombres y es menos preciso.
 */
export async function sugerirMunicipio(
  db: LocalDb,
  token: string | null | undefined,
  latitud: number,
  longitud: number,
): Promise<MunicipioSugerido | null> {
  if (token) {
    try {
      const m = await apiRequest<MunicipioUbicacion | null>('/catalogos/municipios/ubicacion', {
        token,
        query: { latitud: latitud.toFixed(6), longitud: longitud.toFixed(6) },
        timeoutMs: TIMEOUT_MS,
      });
      if (!m) return null;
      const enCatalogo = await db.getFirstAsync<{ id: number }>(
        'SELECT id FROM cat_municipios WHERE id = ? AND provincia_id = ?',
        m.municipioId,
        m.provinciaId,
      );
      return enCatalogo ? { provinciaId: m.provinciaId, municipioId: m.municipioId, aproximado: m.aproximado } : null;
    } catch {
      // Sin red, servidor caído o anterior al endpoint: se intenta con el teléfono
    }
  }

  if (Platform.OS === 'web') return null;
  const [lugar] = await Location.reverseGeocodeAsync({ latitude: latitud, longitude: longitud });
  const encontrado = lugar ? await municipioDeLugar(db, lugar) : null;
  return encontrado ? { ...encontrado, aproximado: false } : null;
}
