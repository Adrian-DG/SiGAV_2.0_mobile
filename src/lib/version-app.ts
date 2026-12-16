import Constants from 'expo-constants';

/**
 * Versión de la app en formato x.x.x (mayor.menor.parche), tomada de "version" en app.json, que queda
 * embebida en el APK. Se muestra para que soporte sepa qué versión tiene cada agente: súbala en cada
 * entrega, junto con el versionCode de Android.
 */
export const VERSION_APP = normalizar(Constants.expoConfig?.version);

function normalizar(version: string | null | undefined): string {
  const [mayor, menor, parche] = (version ?? '')
    .split('.')
    .map((parte) => Number.parseInt(parte, 10))
    .map((n) => (Number.isFinite(n) && n >= 0 ? n : 0));
  return `${mayor ?? 0}.${menor ?? 0}.${parche ?? 0}`;
}
