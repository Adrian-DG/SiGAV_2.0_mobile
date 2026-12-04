/**
 * Catálogos guardados en el dispositivo (tablas cat_* de lib/db/migrate.ts).
 *
 * Se descargan completos de GET /api/catalogos/movil y reemplazan lo guardado; la API indica con
 * una versión (hash del contenido) si cambiaron, así que una sincronización sin cambios no
 * transfiere ni reescribe nada. Agregar un tipo de cierre, una marca o un municipio en el backend
 * llega a la app en la siguiente sincronización, sin publicar otra versión.
 *
 * Como eventos-local.ts, solo depende de la interfaz mínima de la base para poder probarlo aislado.
 */
import type { LocalDb } from '@/features/events/local/eventos-local';
import type { CategoriaEvento } from '@/features/events/types';

import type { CatalogoItem, CatalogosMovil, HospitalItem, ModeloItem, MunicipioItem, PrefijoPlacaItem, TipoEventoItem } from '../api';

export type EstadoCatalogosLocal = {
  version: string;
  /** ISO UTC de la última vez que se confirmó con la API (haya cambiado o no). */
  sincronizadoEn: string;
};

type SqlParam = string | number | null;

type Tabla<T> = {
  nombre: string;
  columnas: string[];
  valores: (item: T) => SqlParam[];
};

const simple = (nombre: string): Tabla<CatalogoItem> => ({
  nombre,
  columnas: ['id', 'nombre'],
  valores: (x) => [x.id, x.nombre],
});

// Un catálogo de la API por tabla del dispositivo (los prefijos de placa usan dos: ver abajo)
type CatalogosSimples = Omit<CatalogosMovil, 'prefijosPlaca' | 'hospitales'>;
const TABLAS: { [K in keyof CatalogosSimples]: Tabla<CatalogosSimples[K][number]> } = {
  provincias: simple('cat_provincias'),
  municipios: {
    nombre: 'cat_municipios',
    columnas: ['id', 'nombre', 'provincia_id'],
    valores: (x: MunicipioItem) => [x.id, x.nombre, x.provinciaId],
  },
  tiposEvento: {
    nombre: 'cat_tipos_evento',
    columnas: ['id', 'nombre', 'categoria'],
    valores: (x: TipoEventoItem) => [x.id, x.nombre, x.categoria],
  },
  tiposCierre: simple('cat_tipos_cierre'),
  nacionalidades: simple('cat_nacionalidades'),
  colores: simple('cat_colores'),
  tiposVehiculo: simple('cat_tipos_vehiculo'),
  marcas: simple('cat_marcas'),
  modelos: {
    nombre: 'cat_modelos',
    columnas: ['id', 'nombre', 'marca_id', 'tipo_vehiculo_id'],
    valores: (x: ModeloItem) => [x.id, x.nombre, x.marcaId, x.tipoVehiculoId],
  },
};

const TABLA_HOSPITALES: Tabla<HospitalItem> = {
  nombre: 'cat_hospitales',
  columnas: ['id', 'nombre', 'provincia_id'],
  valores: (x) => [x.id, x.nombre, x.provinciaId ?? null],
};

const TABLA_PREFIJOS: Tabla<PrefijoPlacaItem> = {
  nombre: 'cat_prefijos_placa',
  columnas: ['id', 'prefijo', 'nombre', 'patron', 'ejemplo'],
  valores: (x) => [x.id, x.prefijo, x.nombre, x.patron, x.ejemplo],
};
const TABLA_PREFIJO_TIPOS: Tabla<{ prefijoId: number; tipoVehiculoId: number }> = {
  nombre: 'cat_prefijo_placa_tipos',
  columnas: ['prefijo_placa_id', 'tipo_vehiculo_id'],
  valores: (x) => [x.prefijoId, x.tipoVehiculoId],
};

/** SQLite limita los parámetros por sentencia (999 en compilaciones antiguas). */
const MAX_PARAMETROS = 900;

const CLAVE_VERSION = 'version';
const CLAVE_SINCRONIZADO = 'sincronizado_en';

// ------------------------------------------------------------------ Escritura

/** Reemplaza todos los catálogos en una sola transacción: queda la versión nueva completa o la anterior. */
export async function guardarCatalogos(db: LocalDb, version: string, catalogos: CatalogosMovil, ahora: Date = new Date()) {
  await db.withTransactionAsync(async () => {
    for (const clave of Object.keys(TABLAS) as (keyof CatalogosSimples)[]) {
      const tabla = TABLAS[clave] as Tabla<unknown>;
      await db.runAsync(`DELETE FROM ${tabla.nombre}`);
      await insertarEnLotes(db, tabla, catalogos[clave] ?? []);
    }

    const prefijos = catalogos.prefijosPlaca ?? [];
    await db.runAsync(`DELETE FROM ${TABLA_PREFIJO_TIPOS.nombre}`);
    await db.runAsync(`DELETE FROM ${TABLA_PREFIJOS.nombre}`);
    await insertarEnLotes(db, TABLA_PREFIJOS, prefijos);
    await insertarEnLotes(
      db,
      TABLA_PREFIJO_TIPOS,
      prefijos.flatMap((p) => p.tipoVehiculoIds.map((tipoVehiculoId) => ({ prefijoId: p.id, tipoVehiculoId }))),
    );
    await db.runAsync(`DELETE FROM ${TABLA_HOSPITALES.nombre}`);
    await insertarEnLotes(db, TABLA_HOSPITALES, catalogos.hospitales ?? []);
    await guardarMeta(db, CLAVE_VERSION, version);
    await guardarMeta(db, CLAVE_SINCRONIZADO, ahora.toISOString());
  });
}

/** La API confirmó que la versión guardada sigue vigente. */
export async function marcarCatalogosVigentes(db: LocalDb, ahora: Date = new Date()) {
  await guardarMeta(db, CLAVE_SINCRONIZADO, ahora.toISOString());
}

async function insertarEnLotes<T>(db: LocalDb, tabla: Tabla<T>, items: T[]) {
  const porLote = Math.floor(MAX_PARAMETROS / tabla.columnas.length);
  const fila = `(${tabla.columnas.map(() => '?').join(', ')})`;

  for (let i = 0; i < items.length; i += porLote) {
    const lote = items.slice(i, i + porLote);
    await db.runAsync(
      `INSERT INTO ${tabla.nombre} (${tabla.columnas.join(', ')}) VALUES ${lote.map(() => fila).join(', ')}`,
      ...lote.flatMap(tabla.valores),
    );
  }
}

const guardarMeta = (db: LocalDb, clave: string, valor: string) =>
  db.runAsync(
    'INSERT INTO catalogos_meta (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
    clave,
    valor,
  );

// ------------------------------------------------------------------ Lectura

/** null si nunca se han descargado los catálogos en este dispositivo. */
export async function obtenerEstadoCatalogos(db: LocalDb): Promise<EstadoCatalogosLocal | null> {
  const filas = await db.getAllAsync<{ clave: string; valor: string }>('SELECT clave, valor FROM catalogos_meta');
  const meta = new Map(filas.map((f) => [f.clave, f.valor]));
  const version = meta.get(CLAVE_VERSION);
  return version ? { version, sincronizadoEn: meta.get(CLAVE_SINCRONIZADO) ?? '' } : null;
}

const ORDEN = 'ORDER BY nombre COLLATE NOCASE';

const listarSimple = (db: LocalDb, tabla: string) => db.getAllAsync<CatalogoItem>(`SELECT id, nombre FROM ${tabla} ${ORDEN}`);

export const listarProvincias = (db: LocalDb) => listarSimple(db, 'cat_provincias');

export const listarMunicipios = (db: LocalDb, provinciaId: number) =>
  db.getAllAsync<CatalogoItem>(`SELECT id, nombre FROM cat_municipios WHERE provincia_id = ? ${ORDEN}`, provinciaId);

export const listarTiposEvento = (db: LocalDb) =>
  db.getAllAsync<{ id: number; nombre: string; categoria: CategoriaEvento }>(
    'SELECT id, nombre, categoria FROM cat_tipos_evento ORDER BY categoria, nombre COLLATE NOCASE',
  );

/** En el orden del catálogo (por Id), como lo definió el backend, no alfabético. */
export const listarTiposCierre = (db: LocalDb) => db.getAllAsync<CatalogoItem>('SELECT id, nombre FROM cat_tipos_cierre ORDER BY id');

export const listarNacionalidades = (db: LocalDb) => listarSimple(db, 'cat_nacionalidades');
export const listarColores = (db: LocalDb) => listarSimple(db, 'cat_colores');
export const listarTiposVehiculo = (db: LocalDb) => listarSimple(db, 'cat_tipos_vehiculo');
export const listarMarcas = (db: LocalDb) => listarSimple(db, 'cat_marcas');

/** Prefijos de placa con sus tipos de vehículo (features/events/form/placa.ts). */
/** Provincia del municipio según el catálogo del dispositivo (null si no está). */
export async function provinciaDeMunicipio(db: LocalDb, municipioId: number): Promise<number | null> {
  const fila = await db.getFirstAsync<{ provincia_id: number }>('SELECT provincia_id FROM cat_municipios WHERE id = ?', municipioId);
  return fila?.provincia_id ?? null;
}

/** Lo que devuelve la geocodificación inversa del teléfono (expo-location), solo los campos de lugar. */
export type LugarGeocodificado = { region: string | null; subregion: string | null; city: string | null; district: string | null };

/** Minúsculas, sin tildes ni prefijos administrativos ("Provincia de", "Municipio"): así se comparan nombres. */
export function normalizarLugar(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^(provincia|municipio|distrito municipal)( de(l)?)?\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Municipio del catálogo que corresponde al lugar geocodificado, o null si no hay uno claro. La
 * provincia sale de `region`; el municipio, del primero de city/subregion/district que coincida
 * dentro de esa provincia (o en todo el país, si el nombre es único).
 */
export function elegirMunicipio(
  lugar: LugarGeocodificado,
  provincias: { id: number; nombre: string }[],
  municipios: { id: number; nombre: string; provincia_id: number }[],
): { provinciaId: number; municipioId: number } | null {
  const provincia = lugar.region
    ? provincias.find((p) => normalizarLugar(p.nombre) === normalizarLugar(lugar.region!))
    : undefined;
  const candidatos = provincia ? municipios.filter((m) => m.provincia_id === provincia.id) : municipios;

  for (const nombre of [lugar.city, lugar.subregion, lugar.district]) {
    if (!nombre) continue;
    const coinciden = candidatos.filter((m) => normalizarLugar(m.nombre) === normalizarLugar(nombre));
    if (coinciden.length === 1) return { provinciaId: coinciden[0].provincia_id, municipioId: coinciden[0].id };
  }
  return null;
}

/** {@link elegirMunicipio} con los catálogos del dispositivo. */
export async function municipioDeLugar(db: LocalDb, lugar: LugarGeocodificado) {
  const provincias = await db.getAllAsync<{ id: number; nombre: string }>('SELECT id, nombre FROM cat_provincias');
  const municipios = await db.getAllAsync<{ id: number; nombre: string; provincia_id: number }>(
    'SELECT id, nombre, provincia_id FROM cat_municipios',
  );
  return elegirMunicipio(lugar, provincias, municipios);
}

export async function listarPrefijosPlaca(db: LocalDb): Promise<PrefijoPlacaItem[]> {
  const prefijos = await db.getAllAsync<Omit<PrefijoPlacaItem, 'tipoVehiculoIds'>>(
    'SELECT id, prefijo, nombre, patron, ejemplo FROM cat_prefijos_placa ORDER BY id',
  );
  const tipos = await db.getAllAsync<{ prefijo_placa_id: number; tipo_vehiculo_id: number }>(
    'SELECT prefijo_placa_id, tipo_vehiculo_id FROM cat_prefijo_placa_tipos ORDER BY tipo_vehiculo_id',
  );
  return prefijos.map((p) => ({
    ...p,
    tipoVehiculoIds: tipos.filter((t) => t.prefijo_placa_id === p.id).map((t) => t.tipo_vehiculo_id),
  }));
}

/** Nombres de catálogo de un vehículo (null si el Id no está o no se eligió). */
export type NombresVehiculo = { tipo: string | null; marca: string | null; modelo: string | null; color: string | null };

export async function obtenerNombresVehiculo(
  db: LocalDb,
  v: { tipoVehiculoId: number | null; marcaId: number | null; modeloId: number | null; colorId: number | null },
): Promise<NombresVehiculo> {
  const fila = await db.getFirstAsync<NombresVehiculo>(
    `SELECT (SELECT nombre FROM cat_tipos_vehiculo WHERE id = ?) AS tipo,
            (SELECT nombre FROM cat_marcas WHERE id = ?) AS marca,
            (SELECT nombre FROM cat_modelos WHERE id = ?) AS modelo,
            (SELECT nombre FROM cat_colores WHERE id = ?) AS color`,
    v.tipoVehiculoId,
    v.marcaId,
    v.modeloId,
    v.colorId,
  );
  return fila ?? { tipo: null, marca: null, modelo: null, color: null };
}

/** Modelos de la marca; si se indica el tipo de vehículo, solo los de ese tipo. */
export const listarModelos = (db: LocalDb, marcaId: number, tipoVehiculoId?: number | null) =>
  tipoVehiculoId
    ? db.getAllAsync<CatalogoItem>(
        `SELECT id, nombre FROM cat_modelos WHERE marca_id = ? AND tipo_vehiculo_id = ? ${ORDEN}`,
        marcaId,
        tipoVehiculoId,
      )
    : db.getAllAsync<CatalogoItem>(`SELECT id, nombre FROM cat_modelos WHERE marca_id = ? ${ORDEN}`, marcaId);

/** Centros de salud del catálogo (para el traslado de la ambulancia). */
export const listarHospitales = (db: LocalDb) => listarSimple(db, 'cat_hospitales');
