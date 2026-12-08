#!/usr/bin/env node
/**
 * Compila desde cero un APK de release apuntando a una API e instala en el teléfono (USB).
 *
 *   npm run build:android:tunnel      API del Dev Tunnel (EXPO_PUBLIC_API_URL_DEV_TUNNEL)
 *   npm run build:android:local       API de esta PC
 *   npm run build:android:prod        API publicada (EXPO_PUBLIC_API_URL_PRODUCTION)
 *   ... -- --no-install               solo compila, no instala
 *
 * El APK de release lleva el bundle de JS incrustado: si Gradle o Metro reutilizan una salida
 * anterior, el teléfono queda con código viejo (o con la URL de otra API). Por eso, antes de compilar:
 *  - borra android/app/build (APK y bundle incrustado anteriores),
 *  - borra la caché de Metro (EXPO_PUBLIC_* se incrusta al transformar y queda en caché),
 * y al terminar comprueba que el APK sea nuevo y que el teléfono lo haya instalado.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const APK = path.join(RAIZ, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

const AMBIENTES = {
  local: { variable: 'EXPO_PUBLIC_API_URL_LOCAL', requerida: false },
  dev_tunnel: { variable: 'EXPO_PUBLIC_API_URL_DEV_TUNNEL', requerida: true },
  production: { variable: 'EXPO_PUBLIC_API_URL_PRODUCTION', requerida: true },
};

const [ambiente, ...resto] = process.argv.slice(2);
const config = AMBIENTES[ambiente];
if (!config) {
  console.error(`Uso: node scripts/build-android.js <${Object.keys(AMBIENTES).join('|')}> [--no-install]`);
  process.exit(1);
}
const instalar = !resto.includes('--no-install');

function fallar(mensaje) {
  console.error(`\n✖ ${mensaje}\n`);
  process.exit(1);
}

/** Lectura mínima de .env/.env.local, solo para validar y mostrar la URL (Expo los carga por su cuenta). */
function leerEnv(archivo) {
  const ruta = path.join(RAIZ, archivo);
  if (!fs.existsSync(ruta)) return {};
  return Object.fromEntries(
    fs.readFileSync(ruta, 'utf8')
      .split(/\r?\n/)
      .map((linea) => linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map(([, clave, valor]) => [clave, valor.replace(/^["']|["']$/g, '')]),
  );
}

function adb(args) {
  return spawnSync('adb', args, { encoding: 'utf8' });
}

function paqueteAndroid() {
  try {
    return JSON.parse(fs.readFileSync(path.join(RAIZ, 'app.json'), 'utf8')).expo.android.package;
  } catch {
    return null;
  }
}

/** Fecha de instalación de la app en el teléfono (ms), o null si no está instalada. */
function fechaInstalacion(paquete) {
  const r = adb(['shell', 'dumpsys', 'package', paquete]);
  const m = r.stdout?.match(/lastUpdateTime=(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/);
  return m ? Date.parse(m[1].replace(' ', 'T')) : null;
}

/** Versión mayor del JDK en `home` (17, 21, 25…), o null si no hay java ahí. */
function versionJdk(home) {
  const java = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!fs.existsSync(java)) return null;
  const r = spawnSync(java, ['-version'], { encoding: 'utf8' });
  const m = `${r.stderr}${r.stdout}`.match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

/**
 * JDK para Gradle. Con JDK 24+ la herramienta prefab de AGP escribe en stderr "WARNING: A
 * restricted method in java.lang.System has been called" y AGP lo toma como error
 * (configureCMake… FAILED en react-native-screens/worklets). Se usa un JDK 17–23:
 * SIGAV_JAVA_HOME si está definido; si no, JAVA_HOME si sirve; si no, uno instalado
 * (los que descarga Gradle en ~/.gradle/jdks, ~/.jdks o Program Files).
 */
function elegirJdk() {
  const compatible = (v) => v !== null && v >= 17 && v < 24;
  if (process.env.SIGAV_JAVA_HOME) {
    const v = versionJdk(process.env.SIGAV_JAVA_HOME);
    if (!compatible(v)) fallar(`SIGAV_JAVA_HOME (${process.env.SIGAV_JAVA_HOME}) no es un JDK 17–23.`);
    return { home: process.env.SIGAV_JAVA_HOME, version: v };
  }
  if (process.env.JAVA_HOME && compatible(versionJdk(process.env.JAVA_HOME))) {
    return { home: process.env.JAVA_HOME, version: versionJdk(process.env.JAVA_HOME) };
  }
  const raices = [
    path.join(os.homedir(), '.gradle', 'jdks'),
    path.join(os.homedir(), '.jdks'),
    ...(process.platform === 'win32'
      ? ['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'Amazon Corretto'].map((d) => path.join(process.env.ProgramFiles || 'C:\\Program Files', d))
      : []),
  ];
  const candidatos = raices
    .filter((r) => fs.existsSync(r))
    .flatMap((r) => fs.readdirSync(r, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(r, d.name)))
    .map((home) => ({ home, version: versionJdk(home) }))
    .filter((j) => compatible(j.version))
    // Preferir el más nuevo dentro del rango (21 antes que 17)
    .sort((a, b) => b.version - a.version);
  if (candidatos.length === 0) {
    fallar(
      `JAVA_HOME (${process.env.JAVA_HOME || 'sin definir'}) es JDK ${versionJdk(process.env.JAVA_HOME || '') ?? '?'} y no se encontró un JDK 17–23.\n` +
        '  Instale JDK 17 o 21 y defina SIGAV_JAVA_HOME con su ruta.',
    );
  }
  return candidatos[0];
}

function borrar(ruta) {
  if (!fs.existsSync(ruta)) return;
  fs.rmSync(ruta, { recursive: true, force: true });
  console.log(`  borrado: ${path.relative(RAIZ, ruta) || ruta}`);
}

// --- Validaciones -------------------------------------------------------------------------------
const env = { ...leerEnv('.env'), ...leerEnv('.env.local'), ...process.env };
const url = env[config.variable];
if (config.requerida && !url) fallar(`Falta ${config.variable} para el ambiente "${ambiente}". Agréguela en .env.local.`);
if ((env.EXPO_PUBLIC_SQLITE_KEY ?? '').length < 16)
  fallar('Falta EXPO_PUBLIC_SQLITE_KEY (mínimo 16 caracteres) en .env.local: clave de cifrado de la base del dispositivo.');

const paquete = paqueteAndroid();
if (!paquete) fallar('No se encontró expo.android.package en app.json.');

if (instalar) {
  const dispositivos = adb(['devices']);
  if (dispositivos.error) fallar('No se encontró adb. Instale Android Platform Tools o use --no-install.');
  const conectados = dispositivos.stdout.split(/\r?\n/).filter((l) => /\tdevice$/.test(l));
  if (conectados.length === 0) fallar('No hay teléfono conectado (adb devices). Conéctelo por USB con depuración activa o use --no-install.');
  if (conectados.length > 1) fallar('Hay varios dispositivos conectados: deje solo uno.');
}

const jdk = elegirJdk();

/**
 * Solo la arquitectura del teléfono conectado (o arm64-v8a sin teléfono): compila ~4 veces más
 * rápido y acorta las rutas de CMake (armeabi-v7a es la más larga; ver unidadCorta()).
 * Se puede forzar con SIGAV_ANDROID_ABI (p. ej. "arm64-v8a,x86_64").
 */
function arquitectura() {
  if (process.env.SIGAV_ANDROID_ABI) return process.env.SIGAV_ANDROID_ABI;
  if (instalar) {
    const abi = adb(['shell', 'getprop', 'ro.product.cpu.abi']).stdout?.trim();
    if (abi) return abi;
  }
  return 'arm64-v8a';
}
const abi = arquitectura();

console.log(`\n▶ Build release · API: ${ambiente} → ${url || '(automática: esta PC, puerto 5282)'}`);
console.log(`  JDK ${jdk.version}: ${jdk.home}`);
console.log(`  Arquitectura: ${abi}\n`);

// --- Limpieza -----------------------------------------------------------------------------------
console.log('Limpiando salidas y cachés anteriores…');
borrar(path.join(RAIZ, 'android', 'app', 'build'));
borrar(path.join(RAIZ, 'android', 'app', '.cxx'));
borrar(path.join(os.tmpdir(), 'metro-cache'));
borrar(path.join(RAIZ, 'node_modules', '.cache', 'metro'));
// Configuración de CMake de un intento anterior (posiblemente con otro JDK)
for (const modulo of ['react-native-screens', 'react-native-worklets', 'react-native-reanimated']) {
  borrar(path.join(RAIZ, 'node_modules', modulo, 'android', '.cxx'));
}
// start.js recuerda el ambiente de la última caché de Metro: ya no aplica
borrar(path.join(RAIZ, 'node_modules', '.cache', 'sigav-api-env'));

// --- Compilación (e instalación) ----------------------------------------------------------------
const inicio = Date.now();
const entorno = {
  ...process.env,
  EXPO_PUBLIC_API_ENV: ambiente,
  JAVA_HOME: jdk.home,
  // Propiedad de Gradle reactNativeArchitectures (gradle.properties) sin tocar el archivo
  ORG_GRADLE_PROJECT_reactNativeArchitectures: abi,
  PATH: `${path.join(jdk.home, 'bin')}${path.delimiter}${process.env.PATH}`,
};
/**
 * En Windows se compila desde una unidad virtual (subst) que apunta a esta carpeta: las rutas
 * de CMake/ninja dentro de android/app/.cxx y node_modules/<lib>/android/.cxx superan los 260
 * caracteres de Windows desde la ruta real del proyecto ("mkdir(...): No such file or directory",
 * "build.ninja still dirty"). Se mapea la carpeta padre (S:\Mobile, ~40 caracteres menos): con
 * el proyecto en la raíz de la unidad (S:\) expo-modules-autolinking no encuentra package.json.
 * Se quita al salir.
 */
function unidadCorta() {
  if (process.platform !== 'win32') return null;
  const ocupada = (letra) => fs.existsSync(`${letra}:\\`);
  const letra = 'STUVWXYRQP'.split('').find((l) => !ocupada(l));
  if (!letra) return null;
  const r = spawnSync('subst', [`${letra}:`, path.dirname(RAIZ)], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  process.on('exit', () => spawnSync('subst', [`${letra}:`, '/D']));
  return path.join(`${letra}:\\`, path.basename(RAIZ));
}
const unidad = unidadCorta();
const raizBuild = unidad ?? RAIZ;
if (unidad) console.log(`\n  Compilando desde ${unidad} (subst → ${RAIZ}) para evitar el límite de rutas de Windows.\n`);

// expo run:android compila e instala; sin instalar se llama a Gradle directamente
// (el --no-install de Expo omite instalar dependencias npm, no el APK)
const build = instalar
  ? spawnSync(
      process.execPath,
      [path.join(raizBuild, 'node_modules', 'expo', 'bin', 'cli'), 'run:android', '--variant', 'release', '--no-bundler'],
      { stdio: 'inherit', cwd: raizBuild, env: entorno },
    )
  : process.platform === 'win32'
    ? // Un .bat se ejecuta con cmd; sin shell: true (Node lo desaconseja con argumentos)
      spawnSync('cmd.exe', ['/d', '/c', path.join(raizBuild, 'android', 'gradlew.bat'), 'assembleRelease'], {
        stdio: 'inherit',
        cwd: path.join(raizBuild, 'android'),
        env: entorno,
      })
    : spawnSync(path.join(raizBuild, 'android', 'gradlew'), ['assembleRelease'], {
        stdio: 'inherit',
        cwd: path.join(raizBuild, 'android'),
        env: entorno,
      });
if (build.status !== 0) fallar(`La compilación falló (código ${build.status ?? build.signal}).`);

// --- Verificación -------------------------------------------------------------------------------
if (!fs.existsSync(APK) || fs.statSync(APK).mtimeMs < inicio) fallar(`No se generó un APK nuevo en ${path.relative(RAIZ, APK)}.`);
console.log(`\n✔ APK nuevo: ${path.relative(RAIZ, APK)} (${(fs.statSync(APK).size / 1024 / 1024).toFixed(1)} MB)`);

if (instalar) {
  const instalada = fechaInstalacion(paquete);
  // lastUpdateTime tiene resolución de segundos y la hora del teléfono puede diferir un poco
  if (!instalada || instalada < inicio - 60_000) {
    fallar('El teléfono no tiene la versión nueva. Instálela a mano: adb install -r ' + path.relative(RAIZ, APK));
  }
  console.log(`✔ Instalada en el teléfono (${paquete}).\n`);
}
