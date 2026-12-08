import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';
import { SQLiteProvider } from 'expo-sqlite';

import { SplashScreenController } from '@/components/splash-screen-controller';
import { AuthProvider, useSession } from '@/contexts/auth-context';
import { asegurarCarpetaBase, conPreparacion, DIRECTORIO_BASE, NOMBRE_BASE } from '@/lib/db/base-local';
import { migrateDbIfNeeded } from '@/lib/db/migrate';
// Registra la tarea de ubicación en segundo plano al cargar la app (también cuando el sistema la relanza)
import '@/features/posicion/seguimiento';

// Base cifrada (SQLCipher) en su carpeta propia: ver lib/db/base-local.ts. onInit debe ser estable
// (SQLiteProvider reabre la base si cambia), por eso se arma una sola vez aquí.
asegurarCarpetaBase();
const iniciarBase = conPreparacion(migrateDbIfNeeded);

export default function RootLayout() {
  return (
    <SQLiteProvider databaseName={NOMBRE_BASE} directory={DIRECTORIO_BASE} onInit={iniciarBase}>
      <AuthProvider>
        <RootNavigator />
        {/* Después del navegador: se dibuja encima mientras se restaura la sesión */}
        <SplashScreenController />
      </AuthProvider>
    </SQLiteProvider>
  );
}

function RootNavigator() {
  const colorScheme = useColorScheme();
  const { session } = useSession();

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Protected guard={!!session}>
          <Stack.Screen name="(app)" options={{ headerShown: false }} />
        </Stack.Protected>

        <Stack.Protected guard={!session}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </ThemeProvider>
  );
}
