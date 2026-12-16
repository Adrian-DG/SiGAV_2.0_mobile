import * as Crypto from 'expo-crypto';
import { useNavigation, useRouter } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Icon, type IconName } from '@/components/ui/icon';
import { IconButton } from '@/components/ui/icon-button';
import { SelectField } from '@/components/ui/select-field';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { Palette } from '@/constants/colors';
import { useSession } from '@/contexts/auth-context';
import type { TipoEventoItem } from '@/features/catalogos/api';
import {
  listarMunicipios,
  listarProvincias,
  listarTiposEvento,
} from '@/features/catalogos/local/catalogos-local';
import { sugerirMunicipio } from '@/features/catalogos/municipio-por-ubicacion';
import { EstadoGps, ULTIMO_MUNICIPIO_KEY } from '@/features/events/components/evento-formulario';
import {
  agregarAlComentario,
  ajustarPersonas,
  MAX_PERSONAS_REPORTE,
  nuevoReporteRapido,
  reporteAEventoForm,
  reporteTieneDatos,
  validarReporte,
  type ReporteRapido,
} from '@/features/events/form/reporte-rapido';
import { toggleTipo } from '@/features/events/form/evento-form';
import { describirError } from '@/features/events/local/enviar-evento';
import { guardarEventoLocal } from '@/features/events/local/eventos-local';
import { pedirPestanaInicio } from '@/features/events/local/pestana-inicio';
import { CategoriaEventoValue, TIPO_APOYO_LABELS, TipoApoyoValue, type TipoApoyo } from '@/features/events/types';
import { solicitarApoyo } from '@/features/prehospitalaria/api';
import { publicarEventoEnCurso } from '@/features/prehospitalaria/local/publicar-evento';
import { useCatalogo } from '@/hooks/use-catalogo';
import { useUbicacionActual } from '@/hooks/use-ubicacion-actual';
import { secureStorage } from '@/lib/storage';

/** Atajos para describir los vehículos sin escribir (se agregan al comentario). */
const VEHICULOS = ['Carro', 'Jeepeta', 'Motocicleta', 'Camión', 'Autobús', 'Patana'];
const COLORES = ['blanco', 'negro', 'gris', 'rojo', 'azul'];
const SITUACIONES = ['Persona atrapada', 'Vehículo en la vía', 'Derrame', 'Incendio'];

/** Tipo de accidente que se marca de entrada: el más común. */
const TIPO_PREDETERMINADO = 'choque';

/** Resultado del envío, para avisar al agente ya de vuelta en el inicio. */
type Resultado = {
  eventoId: number | null;
  errorEvento: string | null;
  apoyosPedidos: string[];
  apoyosFallidos: string[];
};

/**
 * Reporte rápido de accidente: lo esencial para que la central cree el evento y despache el apoyo.
 * Se guarda primero en el dispositivo (nunca se pierde) y enseguida se publica en la central "en
 * curso" con los apoyos pedidos. Sin señal queda en «En curso» para pedir el apoyo desde allí.
 */
export function ReporteAccidente() {
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const db = useSQLiteContext();
  const { session: sesionActual } = useSession();
  const [session] = useState(sesionActual!);
  const sesion =
    session.agente.agenteId && session.agente.unidadId
      ? { agenteId: session.agente.agenteId, unidadId: session.agente.unidadId }
      : null;

  // Hora de llegada y clave del evento: al abrir la pantalla (cuando el agente llegó al lugar)
  const [requestId] = useState(() => Crypto.randomUUID());
  const [llegada] = useState(() => new Date());

  const [reporte, setReporte] = useState<ReporteRapido>(nuevoReporteRapido);
  const [intento, setIntento] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [cambiarLugar, setCambiarLugar] = useState(false);
  const ambulanciaTocada = useRef(false);

  const gps = useUbicacionActual(true);
  const tipos = useCatalogo('tipos-evento', listarTiposEvento);
  const accidentes = tipos.items.filter((t: TipoEventoItem) => t.categoria === CategoriaEventoValue.Accidente);
  const provincias = useCatalogo('provincias', listarProvincias);
  const provinciaId = reporte.provinciaId;
  const municipios = useCatalogo(provinciaId ? `municipios:${provinciaId}` : null, (d) => listarMunicipios(d, provinciaId!));

  // "Choque" marcado de entrada: en la mayoría de los casos el agente no tiene que tocar nada aquí.
  // Mientras no toque los tipos, valen los predeterminados.
  const [tiposTocados, setTiposTocados] = useState(false);
  const predeterminado = accidentes.find((t) => t.nombre.toLowerCase() === TIPO_PREDETERMINADO) ?? accidentes[0];
  const tiposPredeterminados = predeterminado ? [predeterminado.id] : [];
  const tipoEventoIds = tiposTocados ? reporte.tipoEventoIds : tiposPredeterminados;
  const inicial: ReporteRapido = { ...nuevoReporteRapido(), tipoEventoIds: tiposPredeterminados };

  const actual: ReporteRapido = { ...reporte, tipoEventoIds, ubicacion: gps.ubicacion };
  const errores = intento ? validarReporte(actual) : {};
  const faltan = Object.values(validarReporte(actual));

  const actualizar = (cambios: Partial<ReporteRapido>) => setReporte((r) => ({ ...r, ...cambios }));

  const marcarTipo = (id: number) => {
    setTiposTocados(true);
    actualizar({ tipoEventoIds: toggleTipo(tipoEventoIds, id) });
  };

  // Municipio: el último usado por la unidad y, con señal, el que indica el GPS
  const lugarElegido = useRef(false);
  const sugerido = useRef(false);
  /** El municipio se tomó del GPS; 'aproximado': el punto está fuera de todo límite (costa, borde). */
  const [municipioPorGps, setMunicipioPorGps] = useState<false | 'exacto' | 'aproximado'>(false);
  useEffect(() => {
    secureStorage
      .getItem(ULTIMO_MUNICIPIO_KEY)
      .then((raw) => {
        if (!raw) return;
        const ultimo = JSON.parse(raw) as { provinciaId: number; municipioId: number };
        setReporte((r) => (r.municipioId ? r : { ...r, ...ultimo }));
      })
      .catch(() => {});
  }, []);
  const gpsLista = gps.estado === 'lista' ? gps.ubicacion : null;
  useEffect(() => {
    if (!gpsLista || sugerido.current || lugarElegido.current) return;
    sugerido.current = true;
    sugerirMunicipio(db, session.token, gpsLista.latitud, gpsLista.longitud)
      .then((encontrado) => {
        if (!encontrado || lugarElegido.current) return;
        const { aproximado, ...lugar } = encontrado;
        setReporte((r) => ({ ...r, ...lugar }));
        setMunicipioPorGps(aproximado ? 'aproximado' : 'exacto');
      })
      .catch(() => {});
  }, [db, gpsLista, session.token]);

  const nombreMunicipio = municipios.items.find((m) => m.id === reporte.municipioId)?.nombre;
  const nombreProvincia = provincias.items.find((p) => p.id === reporte.provinciaId)?.nombre;
  const mostrarSelectores = cambiarLugar || !reporte.municipioId || !!errores.municipio;

  // ------------------------------------------------------------------ Salir sin perder datos

  usePreventRemove(reporteTieneDatos(actual, inicial) && !resultado, ({ data }) => {
    if (enviando) return;
    Alert.alert('¿Descartar el reporte?', 'No se avisará a la central.', [
      { text: 'Seguir', style: 'cancel' },
      { text: 'Descartar', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ]);
  });

  // Enviado (o guardado sin señal): de vuelta al inicio, con el aviso de lo que pasó
  useEffect(() => {
    if (!resultado) return;
    router.back();
    const { eventoId, errorEvento, apoyosPedidos, apoyosFallidos } = resultado;
    if (eventoId == null) {
      Alert.alert(
        'Guardado sin enviar',
        `${errorEvento ?? 'No se pudo enviar a la central.'}\n\nEl evento quedó en «En curso». Avise por radio a la central y, cuando tenga señal, use «Pedir apoyo» en el evento.`,
      );
      return;
    }
    if (apoyosFallidos.length > 0) {
      Alert.alert(`Evento No. ${eventoId} enviado`, `Pero no se pudo pedir:\n${apoyosFallidos.join('\n')}\n\nReintente con «Pedir apoyo» en el evento o avise por radio.`);
      return;
    }
    const pedidos = apoyosPedidos.length ? ` Pedido: ${apoyosPedidos.join(' y ')}.` : '';
    toast.mostrar({ mensaje: `Evento No. ${eventoId} enviado a la central.${pedidos} Complete los datos en «En curso».`, icono: 'exito' });
  }, [resultado, router, toast]);

  // ------------------------------------------------------------------ Enviar

  async function enviar() {
    setIntento(true);
    setErrorEnvio(null);
    if (faltan.length > 0) return;
    if (!sesion || !session.token) {
      setErrorEnvio('La sesión no tiene agente o unidad: vuelva a iniciar sesión.');
      return;
    }

    setEnviando(true);
    const form = reporteAEventoForm(actual, requestId, llegada);
    const tiposInfo = tipos.items
      .filter((t) => form.tipoEventoIds.includes(t.id))
      .map((t) => ({ id: t.id, nombre: t.nombre, categoria: t.categoria }));

    // 1. En el dispositivo: pase lo que pase con la señal, el evento no se pierde
    let localId: number;
    try {
      localId = await guardarEventoLocal(db, form, sesion, tiposInfo);
    } catch (error) {
      setErrorEnvio(error instanceof Error ? error.message : 'No se pudo guardar el evento.');
      setEnviando(false);
      return;
    }
    pedirPestanaInicio('en_curso');
    secureStorage
      .setItem(ULTIMO_MUNICIPIO_KEY, JSON.stringify({ provinciaId: form.provinciaId, municipioId: form.municipioId }))
      .catch(() => {});

    // 2. En la central, en curso, y 3. los apoyos
    const res: Resultado = { eventoId: null, errorEvento: null, apoyosPedidos: [], apoyosFallidos: [] };
    try {
      res.eventoId = await publicarEventoEnCurso(db, session.token, sesion, localId);
    } catch (error) {
      res.errorEvento = describirError(error);
    }
    if (res.eventoId != null) {
      const apoyos: TipoApoyo[] = [
        ...(actual.pedirAmbulancia ? [TipoApoyoValue.Ambulancia] : []),
        ...(actual.pedirGrua ? [TipoApoyoValue.Grua] : []),
      ];
      for (const tipo of apoyos) {
        const nombre = TIPO_APOYO_LABELS[tipo];
        try {
          await solicitarApoyo(session.token, res.eventoId, {
            tipo,
            cantidadPacientes: tipo === TipoApoyoValue.Ambulancia ? actual.personas : null,
            comentario: actual.comentario.trim() || null,
          });
          res.apoyosPedidos.push(nombre);
        } catch (error) {
          res.apoyosFallidos.push(`• ${nombre}: ${describirError(error)}`);
        }
      }
    }
    setEnviando(false);
    setResultado(res);
  }

  // ------------------------------------------------------------------ Vista

  const apoyo = (tipo: 'ambulancia' | 'grua') => {
    const esAmbulancia = tipo === 'ambulancia';
    const activo = esAmbulancia ? reporte.pedirAmbulancia : reporte.pedirGrua;
    return (
      <ApoyoToggle
        icono={esAmbulancia ? 'ambulancia' : 'grua'}
        titulo={esAmbulancia ? 'Ambulancia' : 'Grúa'}
        activo={activo}
        onPress={() => {
          if (esAmbulancia) ambulanciaTocada.current = true;
          actualizar(esAmbulancia ? { pedirAmbulancia: !activo } : { pedirGrua: !activo });
        }}
      />
    );
  };

  const cambiarPersonas = (delta: number) =>
    setReporte((r) => {
      const personas = ajustarPersonas(r.personas, delta);
      // Con personas involucradas se sugiere la ambulancia, salvo que el agente ya decidió
      const pedirAmbulancia = ambulanciaTocada.current ? r.pedirAmbulancia : personas > 0;
      return { ...r, personas, pedirAmbulancia };
    });

  const textoBoton = [
    'Enviar a la central',
    reporte.pedirAmbulancia || reporte.pedirGrua
      ? `y pedir ${[reporte.pedirAmbulancia && 'ambulancia', reporte.pedirGrua && 'grúa'].filter(Boolean).join(' y ')}`
      : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <SafeAreaView style={styles.flex} edges={['top']}>
      <ScreenHeader title="Reporte de accidente" right={<IconButton icon="cerrar" label="Cerrar" onPress={() => router.back()} />} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.intro}>
            <Icon name="alerta" color={Palette.danger[700]} size={22} />
            <Text style={styles.introTexto}>
              Solo lo esencial para avisar a la central. Cédulas, placas y demás datos se completan después desde «En curso».
            </Text>
          </View>

          {/* 1. Dónde */}
          <Card style={styles.card}>
            <Paso numero={1} titulo="Ubicación" />
            <EstadoGps capturar estado={gps.estado} ubicacion={gps.ubicacion} onReintentar={gps.reintentar} />
            {!!errores.ubicacion && <Text style={styles.error}>{errores.ubicacion}</Text>}
            {mostrarSelectores ? (
              <>
                <SelectField
                  label="Provincia"
                  options={provincias.items}
                  loading={provincias.cargando}
                  value={reporte.provinciaId}
                  onChange={(id) => {
                    lugarElegido.current = true;
                    setMunicipioPorGps(false);
                    actualizar({ provinciaId: id, municipioId: null });
                  }}
                />
                <SelectField
                  label="Municipio"
                  placeholder={reporte.provinciaId ? 'Seleccionar' : 'Elija primero la provincia'}
                  options={municipios.items}
                  loading={municipios.cargando}
                  disabled={!reporte.provinciaId}
                  value={reporte.municipioId}
                  onChange={(id) => {
                    lugarElegido.current = true;
                    setMunicipioPorGps(false);
                    actualizar({ municipioId: id });
                  }}
                  errorText={errores.municipio}
                />
              </>
            ) : (
              <View style={styles.lugar}>
                <View style={styles.flex1}>
                  <Text style={styles.lugarTexto}>
                    {nombreMunicipio ?? 'Municipio'}
                    {nombreProvincia ? `, ${nombreProvincia}` : ''}
                  </Text>
                  <Text style={styles.muted}>{municipioPorGps === 'aproximado'
                      ? 'Según el GPS (cerca del límite: confírmelo)'
                      : municipioPorGps
                        ? 'Según el GPS'
                        : 'Último municipio usado'}</Text>
                </View>
                <Button label="Cambiar" variant="ghost" onPress={() => setCambiarLugar(true)} />
              </View>
            )}
          </Card>

          {/* 2. Qué pasó */}
          <Card style={styles.card}>
            <Paso numero={2} titulo="¿Qué pasó?" />
            {tipos.cargando && <Text style={styles.muted}>Cargando tipos de accidente…</Text>}
            {!tipos.cargando && accidentes.length === 0 && (
              <Text style={styles.error}>No hay tipos de accidente en el dispositivo. Descargue los catálogos con conexión.</Text>
            )}
            <View style={styles.chips}>
              {accidentes.map((t) => (
                <Chip
                  key={t.id}
                  label={t.nombre}
                  selected={tipoEventoIds.includes(t.id)}
                  onPress={() => marcarTipo(t.id)}
                />
              ))}
            </View>
            {!!errores.tipos && <Text style={styles.error}>{errores.tipos}</Text>}
          </Card>

          {/* 3. Cuántos heridos */}
          <Card style={styles.card}>
            <Paso numero={3} titulo="Personas heridas" />
            <Text style={styles.muted}>Cada una se agrega como paciente sin identificar: sus datos los completa después (usted o la ambulancia).</Text>
            <View style={styles.contador}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Un herido menos"
                disabled={reporte.personas === 0}
                onPress={() => cambiarPersonas(-1)}
                style={({ pressed }) => [styles.contadorBoton, reporte.personas === 0 && styles.deshabilitado, pressed && styles.pressed]}>
                <Text style={styles.contadorSigno}>−</Text>
              </Pressable>
              <View style={styles.contadorValor} accessibilityLiveRegion="polite">
                <Text style={styles.contadorNumero}>{reporte.personas}</Text>
                <Text style={styles.muted}>{reporte.personas === 0 ? 'ninguna indicada' : reporte.personas === 1 ? 'herida' : 'heridas'}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Un herido más"
                disabled={reporte.personas >= MAX_PERSONAS_REPORTE}
                onPress={() => cambiarPersonas(1)}
                style={({ pressed }) => [styles.contadorBoton, pressed && styles.pressed]}>
                <Text style={styles.contadorSigno}>+</Text>
              </Pressable>
            </View>
            {!!errores.personas && <Text style={styles.error}>{errores.personas}</Text>}
          </Card>

          {/* 4. Descripción */}
          <Card style={styles.card}>
            <Paso numero={4} titulo="Descripción" />
            <Atajos titulo="Vehículos" items={VEHICULOS} onPress={(v) => actualizar({ comentario: agregarAlComentario(reporte.comentario, v) })} />
            <Atajos
              titulo="Color"
              items={COLORES}
              onPress={(c) => actualizar({ comentario: agregarAlComentario(reporte.comentario, c, ' ') })}
            />
            <Atajos titulo="Situación" items={SITUACIONES} onPress={(s) => actualizar({ comentario: agregarAlComentario(reporte.comentario, s) })} />
            <TextField
              label="Comentario"
              placeholder="Ej. jeepeta gris y motocicleta roja; conductor atrapado"
              value={reporte.comentario}
              onChangeText={(comentario) => actualizar({ comentario })}
              multiline
              maxLength={500}
              style={styles.comentario}
            />
          </Card>

          {/* 5. Apoyo */}
          <Card style={styles.card}>
            <Paso numero={5} titulo="¿Necesita apoyo?" />
            <View style={styles.apoyos}>
              {apoyo('ambulancia')}
              {apoyo('grua')}
            </View>
            <Text style={styles.muted}>La ambulancia la designa Prehospitalaria; la grúa, el call center. Requiere señal.</Text>
          </Card>
        </ScrollView>

        <View style={[styles.barra, { paddingBottom: insets.bottom + 12 }]}>
          {intento && faltan.length > 0 && (
            <Text style={[styles.error, styles.centrado]} accessibilityRole="alert">
              {faltan[0]}
            </Text>
          )}
          {!!errorEnvio && (
            <Text style={[styles.error, styles.centrado]} accessibilityRole="alert">
              {errorEnvio}
            </Text>
          )}
          <Button label={textoBoton} icon="enviar" variant="danger" onPress={enviar} loading={enviando} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Paso({ numero, titulo }: { numero: number; titulo: string }) {
  return (
    <View style={styles.paso}>
      <View style={styles.pasoNumero}>
        <Text style={styles.pasoNumeroTexto}>{numero}</Text>
      </View>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {titulo}
      </Text>
    </View>
  );
}

function Atajos({ titulo, items, onPress }: { titulo: string; items: string[]; onPress: (texto: string) => void }) {
  return (
    <View style={styles.atajos}>
      <Text style={styles.atajosTitulo}>{titulo}</Text>
      <View style={styles.chipsCompactos}>
        {items.map((item) => (
          <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityHint="Lo agrega al comentario"
            onPress={() => onPress(item)}
            style={({ pressed }) => [styles.atajo, pressed && styles.pressed]}>
            <Text style={styles.atajoTexto}>+ {item}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function ApoyoToggle({ icono, titulo, activo, onPress }: { icono: IconName; titulo: string; activo: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: activo }}
      accessibilityLabel={`Pedir ${titulo.toLowerCase()}`}
      onPress={onPress}
      style={({ pressed }) => [styles.apoyo, activo && styles.apoyoActivo, pressed && styles.pressed]}>
      <Icon name={icono} color={activo ? Palette.white : Palette.danger[700]} size={30} />
      <Text style={[styles.apoyoTitulo, activo && styles.apoyoTituloActivo]}>{titulo}</Text>
      <Text style={[styles.apoyoEstado, activo && styles.apoyoTituloActivo]}>{activo ? 'Se pedirá' : 'No pedir'}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: Palette.neutral[50] },
  flex1: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  card: { gap: 12 },
  intro: {
    flexDirection: 'row',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    backgroundColor: Palette.danger[50],
    alignItems: 'center',
  },
  introTexto: { flex: 1, fontSize: 14, fontWeight: '600', color: Palette.danger[800] },
  paso: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pasoNumero: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Palette.neutral[800],
    alignItems: 'center',
    justifyContent: 'center',
  },
  pasoNumeroTexto: { color: Palette.white, fontWeight: '800', fontSize: 15 },
  sectionTitle: { fontSize: 18, fontWeight: '800', color: Palette.neutral[900] },
  muted: { fontSize: 14, color: Palette.neutral[600] },
  error: { fontSize: 14, color: Palette.danger[600], fontWeight: '700' },
  centrado: { textAlign: 'center' },
  pressed: { opacity: 0.7 },
  deshabilitado: { opacity: 0.4 },
  lugar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lugarTexto: { fontSize: 16, fontWeight: '700', color: Palette.neutral[900] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  contador: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 20 },
  contadorBoton: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: Palette.primary[600],
    alignItems: 'center',
    justifyContent: 'center',
  },
  contadorSigno: { fontSize: 34, fontWeight: '800', color: Palette.white, lineHeight: 38 },
  contadorValor: { minWidth: 110, alignItems: 'center' },
  contadorNumero: { fontSize: 44, fontWeight: '800', color: Palette.neutral[900] },
  atajos: { gap: 6 },
  atajosTitulo: { fontSize: 13, fontWeight: '700', color: Palette.neutral[600], textTransform: 'uppercase' },
  chipsCompactos: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  atajo: {
    minHeight: 40,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: Palette.neutral[300],
    backgroundColor: Palette.white,
  },
  atajoTexto: { fontSize: 15, fontWeight: '600', color: Palette.neutral[800] },
  comentario: { minHeight: 80, textAlignVertical: 'top', paddingTop: 12 },
  apoyos: { flexDirection: 'row', gap: 12 },
  apoyo: {
    flex: 1,
    minHeight: 104,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: Palette.danger[600],
    backgroundColor: Palette.white,
  },
  apoyoActivo: { backgroundColor: Palette.danger[600] },
  apoyoTitulo: { fontSize: 17, fontWeight: '800', color: Palette.danger[700] },
  apoyoTituloActivo: { color: Palette.white },
  apoyoEstado: { fontSize: 13, fontWeight: '600', color: Palette.neutral[600] },
  barra: {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: Palette.white,
    borderTopWidth: 1,
    borderTopColor: Palette.neutral[200],
  },
});
