import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Tag } from '@/components/ui/tag';
import { useToast } from '@/components/ui/toast';
import { Palette } from '@/constants/colors';
import { useSession } from '@/contexts/auth-context';
import { listarHospitales } from '@/features/catalogos/local/catalogos-local';
import { useSesionEvento } from '@/features/events/local/use-sesion-evento';
import { formatIdentificacion } from '@/features/events/form/evento-form';
import { RolCiudadanoValue, TipoApoyoValue } from '@/features/events/types';
import { getEventoParaAtencion, getPersonalPrehospitalario, type EventoParaAtencion } from '@/features/prehospitalaria/api';
import { AtencionEditor } from '@/features/prehospitalaria/components/atencion-editor';
import {
  atencionDesdeDetalle,
  glasgowTotal,
  nombrePaciente,
  nuevoPaciente,
  validarPaciente,
  type PacienteForm,
} from '@/features/prehospitalaria/form';
import { guardarAtenciones, obtenerAtenciones, type AtencionesLocales } from '@/features/prehospitalaria/local/atenciones-local';
import { enviarAtenciones } from '@/features/prehospitalaria/local/enviar-atenciones';
import { CAUSA_ATENCION, MOTIVO_NO_TRASLADO } from '@/features/prehospitalaria/types';
import { useCatalogo } from '@/hooks/use-catalogo';
import { useNetworkStatus } from '@/hooks/use-network-status';

type Persona = EventoParaAtencion['ciudadanos'][number];

const nombreDe = (c: Persona) => `${c.nombre ?? ''} ${c.apellido ?? ''}`.trim() || c.identificacion || null;

const ROL_PERSONA: Record<number, string> = { 1: 'Conductor', 2: 'Pasajero', 3: 'Peatón', 4: 'Paciente', 5: 'Otro' };

/** Persona que registró la vial, como paciente a atender (con su atención si ya tenía una). */
function pacienteDePersona(c: Persona): PacienteForm {
  const base = nuevoPaciente(`servidor-${c.id}`, Crypto.randomUUID());
  return {
    ...base,
    ciudadanoId: c.id,
    rol: c.rol,
    identificacion: c.identificacion ? formatIdentificacion(c.identificacion) : '',
    nombre: c.nombre ?? '',
    apellido: c.apellido ?? '',
    sexo: c.sexo,
    edad: c.edad != null ? String(c.edad) : '',
    telefono: c.telefono ?? '',
    atencion: c.atencion ? atencionDesdeDetalle(c.atencion, base.atencion.requestId, () => Crypto.randomUUID()) : base.atencion,
  };
}

function resumen(p: PacienteForm): string {
  const a = p.atencion;
  const partes = [
    a.causa ? CAUSA_ATENCION[a.causa] : null,
    a.fueTrasladado === true ? 'Trasladado' : a.fueTrasladado === false && a.motivoNoTraslado ? MOTIVO_NO_TRASLADO[a.motivoNoTraslado] : null,
    a.signosVitales.length ? `${a.signosVitales.length} ${a.signosVitales.length === 1 ? 'toma' : 'tomas'}` : null,
  ];
  const ultima = a.signosVitales.at(-1);
  const g = ultima ? glasgowTotal(ultima) : null;
  if (g) partes.push(`Glasgow ${g}`);
  return partes.filter(Boolean).join(' · ') || 'Sin datos clínicos';
}

/**
 * Atención prehospitalaria de la ambulancia en un evento del centro (lo registró la vial o lo asignó la
 * central). Muestra el evento y sus personas: la ambulancia atiende a las que ya registró la vial o
 * agrega pacientes nuevos, llena la atención de cada uno y la envía (PUT /eventos/{id}/atenciones). Lo
 * llenado se guarda en el teléfono: sin señal queda en cola y se reintenta. Al enviar puede terminar su
 * participación (queda libre para otros eventos).
 */
export default function AtencionEventoScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const toast = useToast();
  const { session } = useSession();
  const sesion = useSesionEvento();
  const conectado = useNetworkStatus();
  const token = session?.token ?? null;
  const { eventoId: param } = useLocalSearchParams<{ eventoId: string }>();
  const eventoId = Number(param);

  const [evento, setEvento] = useState<EventoParaAtencion | null>(null);
  const [errorEvento, setErrorEvento] = useState<string | null>(null);
  const [local, setLocal] = useState<AtencionesLocales | null>(null);
  const [pacientes, setPacientes] = useState<PacienteForm[] | null>(null);
  const [retirar, setRetirar] = useState(true);
  const [editando, setEditando] = useState<PacienteForm | null>(null);
  const [enviando, setEnviando] = useState(false);
  // null = aún no se pidió (o sin conexión): el editor muestra el selector como "cargando" solo con red
  const [personal, setPersonal] = useState<{ id: number; nombre: string }[] | null>(null);

  const hospitales = useCatalogo('hospitales', listarHospitales);

  const cargar = useCallback(async () => {
    if (!sesion || !Number.isInteger(eventoId)) return;
    const guardadas = await obtenerAtenciones(db, sesion, eventoId);
    setLocal(guardadas);
    let detalle: EventoParaAtencion | null = null;
    if (token) {
      try {
        detalle = await getEventoParaAtencion(token, eventoId);
        setEvento(detalle);
        setErrorEvento(null);
      } catch (error) {
        setErrorEvento(error instanceof Error ? error.message : 'No se pudo cargar el evento.');
      }
    }
    // Lo guardado en el teléfono manda (puede tener cambios sin enviar); si no, lo que tiene el centro
    if (guardadas && guardadas.pacientes.length) {
      setPacientes(guardadas.pacientes);
      setRetirar(guardadas.retirar);
    } else if (detalle) {
      setPacientes(detalle.ciudadanos.filter((c) => c.atencion).map(pacienteDePersona));
    } else {
      setPacientes((actual) => actual ?? []);
    }
  }, [db, sesion, token, eventoId]);

  useEffect(() => {
    let cancelado = false;
    async function run() {
      await Promise.resolve();
      if (!cancelado) await cargar();
    }
    void run();
    return () => {
      cancelado = true;
    };
  }, [cargar]);

  useEffect(() => {
    if (!token || !conectado || personal !== null) return;
    let cancelado = false;
    getPersonalPrehospitalario(token)
      .then((lista) => !cancelado && setPersonal(lista.map((a) => ({ id: a.id, nombre: a.nombre }))))
      .catch(() => !cancelado && setPersonal([]));
    return () => {
      cancelado = true;
    };
  }, [token, conectado, personal]);
  const cargandoPersonal = !!token && conectado && personal === null;

  /** Personas que registró la vial y que aún no tienen atención aquí. */
  const sinAtender = useMemo(() => {
    const atendidas = new Set((pacientes ?? []).map((p) => p.ciudadanoId).filter((id) => id != null));
    return (evento?.ciudadanos ?? []).filter((c) => !atendidas.has(c.id));
  }, [evento, pacientes]);

  const incompletos = (pacientes ?? []).filter((p) => Object.keys(validarPaciente(p)).length > 0).length;

  async function persistir(lista: PacienteForm[], listas: boolean, retirarAlEnviar = retirar) {
    if (!sesion) throw new Error('La sesión no tiene agente o unidad: vuelva a iniciar sesión.');
    await guardarAtenciones(db, sesion, eventoId, lista, retirarAlEnviar, listas);
    setLocal(await obtenerAtenciones(db, sesion, eventoId));
  }

  async function guardarPaciente(p: PacienteForm) {
    const lista = pacientes ?? [];
    const nueva = lista.some((x) => x.key === p.key) ? lista.map((x) => (x.key === p.key ? p : x)) : [...lista, p];
    setPacientes(nueva);
    setEditando(null);
    await persistir(nueva, false);
    toast.mostrar({ mensaje: 'Atención guardada en el teléfono', icono: 'exito' });
  }

  function quitarPaciente(p: PacienteForm) {
    Alert.alert('¿Quitar la atención?', `Se quita la atención de ${nombrePaciente(p)} de este envío.`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Quitar',
        style: 'destructive',
        onPress: () => {
          const nueva = (pacientes ?? []).filter((x) => x.key !== p.key);
          setPacientes(nueva);
          void persistir(nueva, false);
        },
      },
    ]);
  }

  async function enviar() {
    if (!sesion || !token) return;
    const lista = pacientes ?? [];
    if (incompletos) {
      Alert.alert('Faltan datos', 'Complete la atención de los pacientes marcados antes de enviar.');
      return;
    }
    if (!lista.length && !retirar) {
      Alert.alert('Sin pacientes', 'Agregue al menos un paciente o marque que terminó su participación.');
      return;
    }
    setEnviando(true);
    try {
      await persistir(lista, true);
      await enviarAtenciones(db, token, sesion, eventoId);
      toast.mostrar({
        mensaje: retirar ? 'Atención enviada. Su unidad queda libre.' : 'Atención enviada al centro.',
        icono: 'exito',
      });
      if (retirar) router.back();
      else await cargar();
    } catch (error) {
      setLocal(await obtenerAtenciones(db, sesion, eventoId));
      Alert.alert(
        'No se envió',
        `${error instanceof Error ? error.message : 'Error desconocido.'}\n\nQuedó guardada en el teléfono y se reintentará al volver la señal.`,
      );
    } finally {
      setEnviando(false);
    }
  }

  const comoLlegar = () =>
    evento && void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${evento.latitud},${evento.longitud}`);

  if (!Number.isInteger(eventoId) || !sesion) {
    return (
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScreenHeader title="Atención" left={<IconButton icon="atras" label="Volver" onPress={() => router.back()} />} />
        <EmptyState icon="alerta" title="No disponible" description="No se encontró el evento." />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <ScreenHeader
        title={`Atención · evento No. ${eventoId}`}
        left={<IconButton icon="atras" label="Volver" onPress={() => router.back()} />}
        right={<IconButton icon="recargar" label="Actualizar" onPress={() => void cargar()} />}
      />

      {pacientes === null ? (
        <ActivityIndicator style={styles.cargando} color={Palette.primary[500]} />
      ) : (
        <ScrollView contentContainerStyle={styles.contenido}>
          {evento ? (
            <Card style={styles.evento}>
              <View style={styles.wrap}>
                {evento.tipos.map((t) => (
                  <Tag key={t.id} label={t.nombre} />
                ))}
              </View>
              <Text style={styles.lugar}>{[evento.direccion, evento.municipio, evento.provincia].filter(Boolean).join(' · ')}</Text>
              {!!evento.comentario && <Text style={styles.comentario}>{evento.comentario}</Text>}
              {evento.solicitudesApoyo?.filter((s) => s.tipo === TipoApoyoValue.Ambulancia).map((s) => (
                <Text key={s.id} style={styles.pedido}>
                  {s.ficha} pidió ambulancia{s.cantidadPacientes ? ` · ${s.cantidadPacientes} pacientes` : ''}
                  {s.comentario ? `: ${s.comentario}` : ''}
                </Text>
              ))}
              <Button label="Cómo llegar" icon="ubicacion" variant="ghost" onPress={comoLlegar} />
            </Card>
          ) : (
            <Text style={styles.aviso}>
              {errorEvento ?? 'Sin conexión'}: se muestra lo guardado en el teléfono.
            </Text>
          )}

          {!!local?.syncError && !local.enviadas && (
            <Text style={styles.error} accessibilityRole="alert">
              No se envió: {local.syncError}
            </Text>
          )}
          {local?.enviadas && <Text style={styles.ok}>✓ Enviada al centro. Puede corregirla y volver a enviarla.</Text>}

          <Text style={styles.titulo} accessibilityRole="header">
            Pacientes atendidos ({pacientes.length})
          </Text>
          {pacientes.length === 0 && (
            <Text style={styles.nota}>Aún no registra pacientes. Atienda a una persona del evento o agregue un paciente.</Text>
          )}
          {pacientes.map((p) => {
            const incompleto = Object.keys(validarPaciente(p)).length > 0;
            return (
              <Card key={p.key} style={[styles.paciente, incompleto && styles.incompleto]}>
                <Pressable accessibilityRole="button" onPress={() => setEditando(p)}>
                  <Text style={styles.nombre}>{nombrePaciente(p)}</Text>
                  <Text style={styles.detalle}>
                    {ROL_PERSONA[p.rol]}
                    {p.edad ? ` · ${p.edad} años` : ''}
                    {p.identificacion ? ` · ${p.identificacion}` : ''}
                  </Text>
                  <Text style={incompleto ? styles.error : styles.detalle}>
                    {incompleto ? 'Faltan datos de la atención' : resumen(p)}
                  </Text>
                </Pressable>
                <View style={styles.acciones}>
                  <Button label="Editar" icon="editar" variant="ghost" style={styles.flex} onPress={() => setEditando(p)} />
                  <Button label="Quitar" icon="quitar" variant="ghost" style={styles.flex} onPress={() => quitarPaciente(p)} />
                </View>
              </Card>
            );
          })}

          {sinAtender.length > 0 && (
            <>
              <Text style={styles.titulo} accessibilityRole="header">
                Personas registradas en el evento
              </Text>
              {sinAtender.map((c, i) => (
                // Los heridos del reporte rápido llegan sin nombre: se numeran para distinguirlos
                <Card key={c.id} style={styles.persona}>
                  <View style={styles.flex}>
                    <Text style={styles.nombre}>
                      {nombreDe(c) ?? `Herido sin identificar ${sinAtender.slice(0, i + 1).filter((x) => !nombreDe(x)).length}`}
                    </Text>
                    <Text style={styles.detalle}>
                      {ROL_PERSONA[c.rol]}
                      {c.edad != null ? ` · ${c.edad} años` : ''}
                    </Text>
                  </View>
                  <Button label="Atender" icon="signosVitales" variant="outline" onPress={() => setEditando(pacienteDePersona(c))} />
                </Card>
              ))}
            </>
          )}

          <Button
            label="Agregar paciente"
            icon="agregar"
            variant="outline"
            onPress={() => setEditando({ ...nuevoPaciente(Crypto.randomUUID(), Crypto.randomUUID()), rol: RolCiudadanoValue.Paciente })}
          />

          <View style={styles.retirar}>
            <View style={styles.flex}>
              <Text style={styles.nombre}>Terminé mi participación</Text>
              <Text style={styles.detalle}>Al enviar, su unidad queda libre y el evento sale de su lista.</Text>
            </View>
            <Switch
              value={retirar}
              onValueChange={(v) => {
                setRetirar(v);
                if (pacientes.length) void persistir(pacientes, false, v);
              }}
            />
          </View>
        </ScrollView>
      )}

      {pacientes !== null && (
        <View style={styles.pie}>
          {!conectado && <Text style={styles.nota}>Sin señal: al enviar queda en cola y se reintenta.</Text>}
          <Button
            label={retirar ? 'Enviar y finalizar' : 'Enviar al centro'}
            icon="enviar"
            loading={enviando}
            disabled={!token}
            onPress={() => void enviar()}
          />
        </View>
      )}

      <AtencionEditor
        paciente={editando}
        hospitales={hospitales.items}
        personal={personal ?? []}
        cargandoPersonal={cargandoPersonal}
        onCancelar={() => setEditando(null)}
        onGuardar={(p) => void guardarPaciente(p)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cargando: { marginTop: 40 },
  contenido: { padding: 16, gap: 12, paddingBottom: 32, backgroundColor: Palette.neutral[50] },
  evento: { gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  lugar: { fontSize: 15, fontWeight: '700', color: Palette.neutral[900] },
  comentario: { fontSize: 13, fontStyle: 'italic', color: Palette.neutral[700] },
  pedido: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.warning[900],
    backgroundColor: Palette.warning[50],
    borderRadius: 10,
    padding: 8,
  },
  titulo: { fontSize: 13, fontWeight: '800', color: Palette.neutral[500], textTransform: 'uppercase', marginTop: 4 },
  paciente: { gap: 4 },
  incompleto: { borderWidth: 2, borderColor: Palette.danger[200] },
  persona: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  nombre: { fontSize: 16, fontWeight: '800', color: Palette.neutral[900] },
  detalle: { fontSize: 13, color: Palette.neutral[600] },
  acciones: { flexDirection: 'row', gap: 8 },
  retirar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: Palette.white,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: Palette.neutral[100],
  },
  pie: { gap: 8, padding: 16, borderTopWidth: 1, borderTopColor: Palette.neutral[100], backgroundColor: Palette.white },
  nota: { fontSize: 13, color: Palette.neutral[600] },
  aviso: { fontSize: 13, fontWeight: '600', color: Palette.warning[900] },
  error: { fontSize: 13, fontWeight: '600', color: Palette.danger[600] },
  ok: { fontSize: 13, fontWeight: '700', color: Palette.success[700] },
});
