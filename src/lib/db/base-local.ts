import { Directory, File, Paths } from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

/**
 * Base SQLite del dispositivo, cifrada con SQLCipher (plugin expo-sqlite con useSQLCipher en app.json).
 *
 * - Ubicación: carpeta propia de la app, `<documentos de la app>/sigav/datos/sigav.db` (en Android el
 *   almacenamiento interno privado; en iOS la carpeta Documents del sandbox). No es la carpeta por defecto
 *   de expo-sqlite, para que la base quede en un lugar fijo y conocido.
 * - Clave: la define el desarrollador en EXPO_PUBLIC_SQLITE_KEY (.env.local / variables del build). Si
 *   falta, la app no abre la base: nunca se guardan datos sin cifrar.
 * - Instalaciones anteriores tenían `sigav.db` sin cifrar en la carpeta por defecto: la primera vez se copia
 *   completa a la base cifrada (sqlcipher_export) y se borra la vieja, sin perder la cola offline.
 *
 * En web (solo desarrollo) no hay SQLCipher ni carpetas: se usa la base por defecto sin clave.
 */

export const NOMBRE_BASE = 'sigav.db';

const esWeb = Platform.OS === 'web';

/** Carpeta de la base como ruta del sistema (expo-sqlite espera ruta, no URI file://). */
function carpetaBase(): Directory {
  return new Directory(Paths.document, 'sigav', 'datos');
}

function rutaDe(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, '')).replace(/\/+$/, '');
}

/** Directorio que se pasa a SQLiteProvider / openDatabaseAsync (undefined en web). */
export const DIRECTORIO_BASE: string | undefined = esWeb ? undefined : rutaDe(carpetaBase().uri);

function claveBase(): string {
  const clave = process.env.EXPO_PUBLIC_SQLITE_KEY;
  if (!clave || clave.length < 16) {
    throw new Error(
      'Falta EXPO_PUBLIC_SQLITE_KEY (mínimo 16 caracteres) en .env.local: es la clave con que se cifra la base del dispositivo.',
    );
  }
  return clave;
}

/** Literal SQL de la clave (las comillas simples se duplican). */
function literal(texto: string): string {
  return `'${texto.replace(/'/g, "''")}'`;
}

/** Crea la carpeta de la base si no existe (antes de que expo-sqlite abra el archivo). */
export function asegurarCarpetaBase(): void {
  if (esWeb) return;
  const carpeta = carpetaBase();
  if (!carpeta.exists) carpeta.create({ intermediates: true, idempotent: true });
}

/**
 * Debe ser lo primero que se ejecute al abrir la base: aplica la clave, comprueba que sea la correcta y,
 * si queda una base vieja sin cifrar, la importa.
 */
export async function prepararBase(db: SQLite.SQLiteDatabase): Promise<void> {
  if (esWeb) return;
  const clave = claveBase();
  await db.execAsync(`PRAGMA key = ${literal(clave)}`);
  // Con una clave equivocada, la primera lectura falla con "file is not a database".
  await db.getFirstAsync('SELECT count(*) FROM sqlite_master');
  await importarBaseSinCifrar(db);
}

/** Base sin cifrar de versiones anteriores, en la carpeta por defecto de expo-sqlite. */
async function importarBaseSinCifrar(db: SQLite.SQLiteDatabase): Promise<void> {
  const directorioViejo: string | null = SQLite.defaultDatabaseDirectory;
  if (!directorioViejo) return;
  const rutaVieja = `${directorioViejo.replace(/\/+$/, '')}/${NOMBRE_BASE}`;
  if (rutaVieja === `${DIRECTORIO_BASE}/${NOMBRE_BASE}`) return;
  if (!new File(`file://${rutaVieja}`).exists) return;

  // Solo se importa sobre una base cifrada todavía vacía; si ya tiene datos, la vieja quedó de un intento
  // anterior que no llegó a borrarla.
  const tablas = await db.getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'");
  if ((tablas?.n ?? 0) === 0) {
    await db.execAsync(`ATTACH DATABASE ${literal(rutaVieja)} AS vieja KEY ''`);
    try {
      const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA vieja.user_version');
      await db.execAsync("SELECT sqlcipher_export('main', 'vieja')");
      // sqlcipher_export no copia user_version: sin ella migrateDbIfNeeded volvería a crear las tablas.
      await db.execAsync(`PRAGMA main.user_version = ${Number(version?.user_version ?? 0)}`);
    } finally {
      await db.execAsync('DETACH DATABASE vieja');
    }
  }

  try {
    await SQLite.deleteDatabaseAsync(NOMBRE_BASE);
  } catch (e) {
    console.warn('[base-local] no se pudo borrar la base sin cifrar', e instanceof Error ? e.message : e);
  }
}

/** onInit de SQLiteProvider: clave (e importación) y luego las migraciones del esquema. */
export function conPreparacion(migrar: (db: SQLite.SQLiteDatabase) => Promise<void>) {
  return async (db: SQLite.SQLiteDatabase) => {
    await prepararBase(db);
    await migrar(db);
  };
}

/** Conexión fuera de React (tareas en segundo plano), con la misma carpeta y clave que la app. */
export async function abrirBaseLocal(): Promise<SQLite.SQLiteDatabase> {
  asegurarCarpetaBase();
  const db = await SQLite.openDatabaseAsync(NOMBRE_BASE, undefined, DIRECTORIO_BASE);
  await prepararBase(db);
  return db;
}
