import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { ActivityIndicator, Alert, AppState, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Fab } from '@/components/ui/fab';
import { IconButton } from '@/components/ui/icon-button';
import { useToast } from '@/components/ui/toast';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Palette } from '@/constants/colors';
import { useSession } from '@/contexts/auth-context';
import { AvisoVencimiento } from '@/features/auth/aviso-vencimiento';
import { completarEvento, getDenominacionActual, getEstadisticasEventosHoy } from '@/features/events/api';
import { agentesDeLaUnidad, describirAgente, esPrehospitalaria } from '@/lib/jwt';
import { retirarApoyo, solicitarApoyo } from '@/features/prehospitalaria/api';
import { SolicitarApoyoSheet } from '@/features/prehospitalaria/components/solicitar-apoyo-sheet';
import { atencionesSinEnviar, purgarAtencionesEnviadas } from '@/features/prehospitalaria/local/atenciones-local';
import { enviarAtencionesPendientes } from '@/features/prehospitalaria/local/enviar-atenciones';
import { publicarEventoEnCurso } from '@/features/prehospitalaria/local/publicar-evento';
import { EventCard } from '@/features/events/components/event-card';
import { TipoRegistroSheet } from '@/features/events/components/tipo-registro-sheet';
import { PendientesOtrasSesiones } from '@/features/events/components/pendientes-otras-sesiones';
import { UnitSummaryCard } from '@/features/events/components/unit-summary-card';
import {
  cerradoYaNoSeEnvia,
  describirError,
  detieneLoteDeEnvio,
  entregarEvento,
  enviarEventoLocal,
  publicarCambiosPendientes,
} from '@/features/events/local/enviar-evento';
import { intervaloEnvioAutomaticoMs, registrarIntentoAutomatico } from '@/features/events/local/envio-automatico';
import {
  asignadosEnDispositivo,
  borrarEventosEnviadosDeSesion,
  cerrarEventoLocal,
  contarEventosLocales,
  descartarEventoLocal,
  ESTATUS_LOCAL_LABELS,
  listarEventosLocales,
  purgarEnviadosAntiguos,
  retirarAsignadosNoVigentes,
  type EstatusLocal,
  type EventoLocalListItem,
} from '@/features/events/local/eventos-local';
import { tomarPestanaInicio } from '@/features/events/local/pestana-inicio';
import { Icon } from '@/components/ui/icon';
import { useSesionEvento } from '@/features/events/local/use-sesion-evento';
import {
  EstadoEventoValue,
  TIPO_APOYO_LABELS,
  TipoApoyoValue,
  type DenominacionActual,
  type ResumenEventos,
  type TipoApoyo,
} from '@/features/events/types';
import { ApiError, NETWORK_ERROR_STATUS } from '@/lib/api-client';
import {
  cambiarAgenteEvento,
  confirmarLlegadaApoyo,
  confirmarRecibido,
  getEventosAsignados,
  iniciarEvento,
  marcarEnCamino,
  marcarEnEsperaApoyo,
  reanudarAtencion,
  registrarServicioGrua,
  traspasarEvento,
  type EventoAsignado,
} from '@/features/events/asignados/api';
import { abrirAsignadoEnDispositivo } from '@/features/events/asignados/importar';
import { EventoAsignadoCard } from '@/features/events/asignados/evento-asignado-card';
import { useNotificaciones } from '@/features/notificaciones/notificaciones-context';
import { EstadoUbicacion } from '@/features/posicion/components/estado-ubicacion';
import { reportarOcupacion } from '@/features/posicion/seguimiento';
import { borrarFoto } from '@/features/scan/fotos';
import { useNetworkStatus } from '@/hooks/use-network-status';
import { VERSION_APP } from '@/lib/version-app';

const ESTATUS: EstatusLocal[] = ['en_curso', 'por_enviar', 'enviado'];

const SIN_EVENTOS: Record<EstatusLocal, string> = {
  en_curso: 'No hay eventos en curso. Registre uno con el botón «Nuevo evento».',
  por_enviar: 'No hay eventos cerrados pendientes de enviar.',
  enviado: 'No hay eventos enviados en los últimos 7 días desde este dispositivo.',
};

const esErrorDeRed = (error: unknown) => error instanceof ApiError && error.status === NETWORK_ERROR_STATUS;

const eventos = (n: number) => (n === 1 ? '1 evento' : `${n} eventos`);
const numerosEvento = (ids: number[]) => ids.map((id) => `No. ${id}`).join(', ');

type ResultadoLote = { total: number; enviados: number; fallidos: string[] };

type EventsState =
  | { status: 'loading' }
  | { status: 'ready'; items: EventoLocalListItem[] }
  | { status: 'error'; message: string };

export default function HomeScreen() {
  const router = useRouter();
  const { session, signOut } = useSession();
  const toast = useToast();
  const isConnected = useNetworkStatus();
  const db = useSQLiteContext();
  const sesion = useSesionEvento();

  const [estatus, setEstatus] = useState<EstatusLocal>('en_curso');
  const [conteo, setConteo] = useState<Record<EstatusLocal, number> | null>(null);
  const [resumen, setResumen] = useState<ResumenEventos | null>(null);
  const [isLoadingResumen, setIsLoadingResumen] = useState(true);
  const [denominacion, setDenominacion] = useState<DenominacionActual | null>(null);
  const [eventsState, setEventsState] = useState<EventsState>({ status: 'loading' });
  // Asignados que el agente ya trajo al dispositivo para editarlos: se listan con los propios
  const [enDispositivo, setEnDispositivo] = useState<number[]>([]);
  // Bumping this re-triggers every load effect below; it's how pull-to-refresh and the
  // "Reintentar" button re-fetch without exposing the fetchers themselves outside the effects.
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [enviandoTodos, setEnviandoTodos] = useState(false);
  // Evento para el que se pide ambulancia: asignado (ya en el centro) o propio del dispositivo
  const [pedidoApoyo, setPedidoApoyo] = useState<{ serverId: number | null; localId: number | null } | null>(null);
  // Nuevo evento: primero se elige accidente (reporte rápido) o asistencia (formulario completo)
  const [eligiendoTipo, setEligiendoTipo] = useState(false);

  const token = session?.token;
  // Ambulancia: en los eventos donde la designaron registra la atención de los pacientes
  const esAmbulancia = !!session && esPrehospitalaria(session.agente);
  const unidadId = session?.agente.unidadId;
  // Cada cuánto se envían solos los eventos cerrados (lo fija la API en el token)
  const intervaloMs = intervaloEnvioAutomaticoMs(session?.agente);

  const agenteId = sesion?.agenteId;

  // Con componente, cada tarjeta indica cuál de los dos agentes atiende el evento
  const agentesUnidad = session?.agente.componente ? agentesDeLaUnidad(session.agente) : null;
  const agenteQueAtiende = (id: number | null) => {
    if (!agentesUnidad) return null;
    const agente = agentesUnidad.find((a) => a.agenteId === (id ?? agenteId));
    return agente ? describirAgente(agente) : null;
  };

  // Resumen y denominación vienen de la API (sin conexión simplemente no se muestran).
  // Los eventos, del dispositivo: se registran, editan y cierran aquí hasta que el agente los envía.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    async function run() {
      setIsLoadingResumen(true);
      try {
        const response = await getEstadisticasEventosHoy(token!);
        if (!cancelled) setResumen(response.resumen);
      } catch {
        if (!cancelled) setResumen(null);
      } finally {
        if (!cancelled) setIsLoadingResumen(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [token, refreshNonce]);

  useEffect(() => {
    if (!agenteId || !unidadId) return;
    const duenio = { agenteId, unidadId };
    let cancelled = false;
    async function run() {
      setEventsState({ status: 'loading' });
      try {
        const [items, totales, importados] = await Promise.all([
          listarEventosLocales(db, duenio, estatus),
          contarEventosLocales(db, duenio),
          asignadosEnDispositivo(db, duenio),
        ]);
        if (!cancelled) {
          setEventsState({ status: 'ready', items });
          setConteo(totales);
          setEnDispositivo(importados);
        }
        // Se recarga tras registrar, cerrar o enviar un evento: el call center debe saber de inmediato
        // qué agentes quedaron ocupados (o libres) por eventos que solo están en el dispositivo
        reportarOcupacion();
      } catch {
        if (!cancelled) setEventsState({ status: 'error', message: 'No se pudieron leer los eventos del dispositivo.' });
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [db, agenteId, unidadId, estatus, refreshNonce]);

  useEffect(() => {
    if (!token || !unidadId) return;

    let cancelled = false;
    async function run() {
      try {
        const response = await getDenominacionActual(token!, unidadId!);
        if (!cancelled) setDenominacion(response);
      } catch {
        if (!cancelled) setDenominacion(null);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [token, unidadId, refreshNonce]);

  // Eventos asignados por el call center: viven en el servidor. Se piden de nuevo con cada aviso del
  // hub (asignado o anulado) y al reconectarse, por si se perdió alguno con la app cerrada.
  const { estado: estadoAvisos, versionEventos } = useNotificaciones();
  const [asignados, setAsignados] = useState<EventoAsignado[] | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    getEventosAsignados(token)
      .then(async (items) => {
        if (cancelled) return;
        setAsignados(items);
        if (!agenteId || !unidadId) return;
        // Los que ya se trajeron al teléfono y el centro anuló, completó o reasignó: ya no se pueden enviar.
        // Los cerrados aquí solo se quitan si el servidor lo confirma (pueden tener fotos por subir).
        const retirados = await retirarAsignadosNoVigentes(db, { agenteId, unidadId }, items.map((i) => i.id), (serverId, requestId) =>
          cerradoYaNoSeEnvia(token, unidadId, serverId, requestId),
        );
        if (retirados.serverIds.length === 0) return;
        retirados.fotos.forEach(borrarFoto);
        const numeros = retirados.serverIds.map((id) => `No. ${id}`).join(', ');
        Alert.alert(
          retirados.serverIds.length === 1 ? 'Evento retirado' : 'Eventos retirados',
          `El centro de operaciones anuló, completó o reasignó ${retirados.serverIds.length === 1 ? 'el evento' : 'los eventos'} ${numeros}. ` +
            'Se quitaron de este teléfono: ya no debe atenderlos.',
        );
        if (!cancelled) setRefreshNonce((n) => n + 1);
      })
      .catch(() => {
        // Sin conexión se conservan los últimos que se vieron
      });
    return () => {
      cancelled = true;
    };
  }, [db, token, agenteId, unidadId, refreshNonce, versionEventos]);

  // Acuse de recibo: la central sabe que la unidad vio el evento que le asignó, reasignó o designó. Solo con la
  // app en primer plano (el agente tiene la lista delante), no al recibir el aviso en segundo plano. Cada evento
  // se confirma una vez; si falla (sin señal) se reintenta en la próxima carga o al volver a la app.
  const acusados = useRef(new Set<number>());
  useEffect(() => {
    if (!token || !asignados) return;
    const pendientes = new Set(asignados.filter((e) => e.acusePendiente).map((e) => e.id));
    // El servidor ya no lo espera (confirmado, o el evento salió de la unidad): si vuelve a pedirlo, se reenvía
    for (const id of acusados.current) if (!pendientes.has(id)) acusados.current.delete(id);

    const confirmar = () => {
      if (AppState.currentState !== 'active') return;
      for (const id of pendientes) {
        if (acusados.current.has(id)) continue;
        acusados.current.add(id);
        confirmarRecibido(token, id).catch(() => acusados.current.delete(id));
      }
    };
    confirmar();
    const suscripcion = AppState.addEventListener('change', (s) => s === 'active' && confirmar());
    return () => suscripcion.remove();
  }, [token, asignados]);

  const refetchAll = () => setRefreshNonce((n) => n + 1);

  // Una vez por apertura: los enviados de hace más de 7 días se borran del teléfono
  useEffect(() => {
    purgarEnviadosAntiguos(db, new Date())
      .then((fotos) => fotos.forEach(borrarFoto))
      .catch(() => {
        // Se intentará en la próxima apertura
      });
    purgarAtencionesEnviadas(db, new Date()).catch(() => {});
  }, [db]);

  // ------------------------------------------------------------------ Envío de los por enviar

  // Un solo lote a la vez (botón "Enviar todos", al recuperar señal o antes de cerrar sesión)
  const enviandoLote = useRef(false);

  /**
   * Envía uno por uno los eventos cerrados (con mala señal, varios a la vez compiten por el ancho
   * de banda). Si falla por falta de red (o terminó la sesión), no se insiste con los demás. Devuelve
   * null si ya hay un lote en curso. `automatico`: salta los que la API rechazó (no se arreglan
   * reintentando); el agente los corrige o los envía a mano.
   */
  async function enviarPorEnviar(automatico = false): Promise<ResultadoLote | null> {
    if (!token || !sesion || enviandoLote.current) return null;
    enviandoLote.current = true;
    setEnviandoTodos(true);
    try {
      const cerrados = await listarEventosLocales(db, sesion, 'por_enviar');
      // Los más antiguos primero (el listado viene con los más recientes arriba)
      const porEnviar = (automatico ? cerrados.filter((e) => !e.envioRechazado) : cerrados).reverse();
      const fallidos: string[] = [];
      let enviados = 0;
      for (const [i, item] of porEnviar.entries()) {
        try {
          await enviarEventoLocal(db, token, sesion, item.localId);
          enviados++;
        } catch (error) {
          fallidos.push(`• ${item.tipos.join(', ') || 'Evento'}: ${describirError(error)}`);
          if (detieneLoteDeEnvio(error)) {
            const resto = porEnviar.length - i - 1;
            if (resto > 0) fallidos.push(`• ${resto === 1 ? 'Otro evento' : `Otros ${resto} eventos`}: sin intentar, no hay conexión.`);
            break;
          }
        }
      }
      return { total: porEnviar.length, enviados, fallidos };
    } finally {
      enviandoLote.current = false;
      setEnviandoTodos(false);
      refetchAll();
    }
  }

  async function enviarTodos() {
    const n = conteo?.por_enviar ?? 0;
    toast.mostrar({ mensaje: `Enviando ${eventos(n)}…`, duracion: 60_000 });
    const resultado = await enviarPorEnviar();
    if (!resultado) return;
    if (resultado.fallidos.length === 0) {
      toast.mostrar({ mensaje: `${resultado.enviados === 1 ? 'Se envió 1 evento' : `Se enviaron ${resultado.enviados} eventos`} al centro`, icono: 'exito' });
      return;
    }
    toast.mostrar({ mensaje: `Faltan eventos por enviar`, icono: 'error' });
    Alert.alert(
      resultado.enviados > 0 ? `Se enviaron ${resultado.enviados} de ${resultado.total}` : 'No se pudo enviar',
      `Los que faltan siguen guardados en el teléfono.\n\n${resultado.fallidos.join('\n')}`,
    );
  }

  // Al recuperar la señal se envían solos los que estaban cerrados (sin preguntar: ya se cerraron)
  const conexionAnterior = useRef(isConnected);
  const porEnviarAhora = conteo?.por_enviar ?? 0;
  useEffect(() => {
    const recuperada = !conexionAnterior.current && isConnected;
    conexionAnterior.current = isConnected;
    if (recuperada) {
      void enviarAtencionesGuardadas();
      void enviarCambiosGuardados();
    }
    if (!recuperada || porEnviarAhora === 0) return;
    registrarIntentoAutomatico();
    void enviarPorEnviar(true).then((resultado) => {
      if (!resultado || resultado.total === 0) return;
      toast.mostrar(
        resultado.fallidos.length === 0
          ? { mensaje: `Señal recuperada: ${resultado.enviados === 1 ? 'se envió 1 evento' : `se enviaron ${resultado.enviados} eventos`}`, icono: 'exito' }
          : {
              mensaje: `Señal recuperada, pero ${
                resultado.total - resultado.enviados === 1
                  ? '1 evento no se pudo enviar'
                  : `${resultado.total - resultado.enviados} eventos no se pudieron enviar`
              }`,
              icono: 'error',
            },
      );
    });
    // enviarPorEnviar cambia en cada render; solo importa el cambio de conexión
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected]);

  // Envío automático de los por enviar (el agente pudo olvidar enviarlos): al abrir la pantalla, al volver
  // la app al frente y cada intervalo que fija la API en el token (10 min si no lo trae); también cubre los que fallaron con la API caída o por timeout.
  // Con la app en segundo plano lo hace la tarea de ubicación (features/posicion/seguimiento.ts).
  const reintentarEnvio = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    reintentarEnvio.current = async () => {
      if (!sesion) return;
      const red = await NetInfo.fetch();
      if (red.isConnected === false || red.isInternetReachable === false) return;
      await enviarAtencionesGuardadas();
      await enviarCambiosGuardados();
      registrarIntentoAutomatico();
      const pendientes = await contarEventosLocales(db, sesion);
      if (pendientes.por_enviar === 0) return;
      const resultado = await enviarPorEnviar(true);
      if (!resultado || resultado.enviados === 0) return;
      toast.mostrar({
        mensaje: resultado.enviados === 1 ? 'Se envió 1 evento pendiente' : `Se enviaron ${resultado.enviados} eventos pendientes`,
        icono: 'exito',
      });
    };
  });
  useEffect(() => {
    if (!token || !agenteId || !unidadId) return;
    const reintentar = () => void reintentarEnvio.current().catch(() => {});
    reintentar();
    const intervalo = setInterval(reintentar, intervaloMs);
    const suscripcion = AppState.addEventListener('change', (estado) => {
      if (estado !== 'active') return;
      // La tarea en segundo plano pudo enviar algunos mientras tanto
      setRefreshNonce((n) => n + 1);
      reintentar();
    });
    return () => {
      clearInterval(intervalo);
      suscripcion.remove();
    };
  }, [token, agenteId, unidadId, intervaloMs]);

  /** Cambios a eventos que la central ya tiene, guardados sin señal (o que la API rechazó por un momento). */
  async function enviarCambiosGuardados() {
    if (!token || !sesion) return;
    try {
      const enviados = await publicarCambiosPendientes(db, token, sesion);
      if (enviados > 0) toast.mostrar({ mensaje: enviados === 1 ? 'Se enviaron a la central los cambios de 1 evento' : `Se enviaron a la central los cambios de  eventos`, icono: 'exito' });
    } catch {
      // Siguen marcados: se reintentan en el próximo ciclo
    }
  }

  /** Atenciones prehospitalarias que quedaron en cola (sin señal o con la API caída). */
  async function enviarAtencionesGuardadas() {
    if (!token || !sesion) return;
    try {
      const enviadas = await enviarAtencionesPendientes(db, token, sesion);
      if (enviadas === 0) return;
      toast.mostrar({
        mensaje: enviadas === 1 ? 'Se envió la atención prehospitalaria pendiente' : `Se enviaron ${enviadas} atenciones pendientes`,
        icono: 'exito',
      });
      refetchAll();
    } catch {
      // Siguen en cola: se reintentan en el próximo ciclo
    }
  }

  /**
   * Pide apoyo (ambulancia o grúa). Un evento propio solo vive en el teléfono: se publica antes en
   * el centro (en curso) para que se vea y se pueda designar la unidad de apoyo.
   */
  async function confirmarPedidoApoyo(datos: { tipo: TipoApoyo; cantidadPacientes: number | null; comentario: string | null }) {
    if (!token || !sesion || !pedidoApoyo) return;
    try {
      const eventoId = pedidoApoyo.serverId ?? (await publicarEventoEnCurso(db, token, sesion, pedidoApoyo.localId!));
      await solicitarApoyo(token, eventoId, datos);
      const quien = datos.tipo === TipoApoyoValue.Grua ? 'El call center' : 'Prehospitalaria';
      const nombre = TIPO_APOYO_LABELS[datos.tipo];
      toast.mostrar({
        mensaje: `${nombre.charAt(0).toUpperCase()}${nombre.slice(1)} pedida para el evento No. ${eventoId}. ${quien} le avisará cuál va.`,
        icono: 'exito',
      });
    } catch (error) {
      throw new Error(describirError(error));
    } finally {
      refetchAll();
    }
  }

  const abrirAtencion = (eventoId: number) =>
    router.push({ pathname: '/atencion/[eventoId]', params: { eventoId: String(eventoId) } });

  /** Acción sobre un evento asignado: si falla se avisa; siempre se refresca la lista. */
  async function operarAsignado(accion: () => Promise<unknown>, titulo: string) {
    try {
      await accion();
    } catch (error) {
      Alert.alert(titulo, describirError(error));
      throw error;
    } finally {
      refetchAll();
    }
  }

  /**
   * Unidad principal con apoyo en camino o en el lugar: esperarlo, reanudar o entregar el evento a la
   * ambulancia. Uno que está en el teléfono se entrega con lo registrado (datos y fotos) y queda enviado.
   */
  function accionesApoyo(eventoId: number, localId: number | null) {
    if (!token || !sesion) return undefined;
    return {
      onEsperar: () => operarAsignado(() => marcarEnEsperaApoyo(token, eventoId), 'No se pudo marcar la espera'),
      onReanudar: () => operarAsignado(() => reanudarAtencion(token, eventoId), 'No se pudo reanudar la atención'),
      onEntregar: async (apoyo: { unidadId: number; ficha: string }) => {
        await operarAsignado(
          () => (localId != null ? entregarEvento(db, token, sesion, localId, apoyo.unidadId) : traspasarEvento(token, eventoId, apoyo.unidadId)),
          'No se pudo entregar el evento',
        );
        toast.mostrar({ mensaje: `Evento No. ${eventoId} entregado a ${apoyo.ficha}`, icono: 'exito' });
      },
    };
  }

  // ------------------------------------------------------------------ Cerrar sesión

  // Mientras se envían los pendientes antes de salir, un segundo toque no repite el proceso
  const cerrandoSesion = useRef(false);

  /**
   * Cerrar sesión: primero se confirma. Los eventos y las atenciones prehospitalarias solo viven en este
   * teléfono hasta enviarlos, así que no se sale con nada sin enviar: los eventos en curso y las atenciones
   * en borrador deben terminarse antes, y lo que está listo en cola se envía aquí mismo (si algo no se puede
   * enviar, la sesión sigue abierta). Confirmado que no queda nada pendiente, se borran del teléfono los
   * eventos de la sesión (el centro ya los tiene).
   */
  function pedirCierreSesion() {
    if (cerrandoSesion.current) return;
    Alert.alert('¿Cerrar sesión?', 'Dejará de compartir la ubicación de la unidad con el centro de operaciones.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Cerrar sesión', style: 'destructive', onPress: () => void validarYCerrarSesion() },
    ]);
  }

  async function validarYCerrarSesion() {
    if (!sesion) {
      await signOut();
      return;
    }
    const pendientes = await contarEventosLocales(db, sesion);

    if (pendientes.en_curso > 0) {
      setEstatus('en_curso');
      Alert.alert(
        'Tiene eventos en curso',
        `${pendientes.en_curso === 1 ? 'Hay 1 evento en curso' : `Hay ${pendientes.en_curso} eventos en curso`} sin cerrar. ` +
          'Ciérrelos y envíelos antes de cerrar sesión: si sale ahora no se enviarán al centro.',
      );
      return;
    }

    const atenciones = await atencionesSinEnviar(db, sesion);
    if (atenciones.borradores.length > 0) {
      Alert.alert(
        'Tiene atenciones sin terminar',
        `${
          atenciones.borradores.length === 1
            ? 'Hay 1 atención prehospitalaria'
            : `Hay ${atenciones.borradores.length} atenciones prehospitalarias`
        } sin terminar (${numerosEvento(atenciones.borradores)}). ` + 'Termínelas y envíelas antes de cerrar sesión.',
      );
      return;
    }

    if (pendientes.por_enviar === 0 && atenciones.enCola.length === 0) {
      await borrarEventosYCerrarSesion();
      return;
    }

    if (pendientes.por_enviar > 0) setEstatus('por_enviar');
    const partes = [
      pendientes.por_enviar > 0 && (pendientes.por_enviar === 1 ? '1 evento cerrado' : `${pendientes.por_enviar} eventos cerrados`),
      atenciones.enCola.length > 0 &&
        (atenciones.enCola.length === 1 ? '1 atención prehospitalaria' : `${atenciones.enCola.length} atenciones prehospitalarias`),
    ].filter(Boolean);
    Alert.alert(
      'Tiene envíos pendientes',
      `Hay ${partes.join(' y ')} sin enviar al centro. Se enviarán ahora y luego se cerrará la sesión.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Enviar y cerrar sesión', onPress: () => void enviarPendientesYCerrarSesion(pendientes.por_enviar > 0) },
      ],
    );
  }

  async function enviarPendientesYCerrarSesion(hayEventos: boolean) {
    if (!token || !sesion || cerrandoSesion.current) return;
    cerrandoSesion.current = true;
    try {
      toast.mostrar({ mensaje: 'Enviando pendientes…', duracion: 60_000 });

      if (hayEventos) {
        const resultado = await enviarPorEnviar();
        if (!resultado) {
          toast.mostrar({ mensaje: 'Ya se están enviando los eventos. Espere y vuelva a cerrar sesión.' });
          return;
        }
        const { fallidos } = resultado;
        if (fallidos.length > 0) {
          toast.mostrar({ mensaje: 'No se cerró la sesión: hay eventos sin enviar', icono: 'error' });
          Alert.alert(
            'No se pudo cerrar la sesión',
            `${
              resultado.total - resultado.enviados === 1
                ? '1 evento no se pudo enviar'
                : `${resultado.total - resultado.enviados} eventos no se pudieron enviar`
            }. ` + `Siguen guardados en el teléfono; reintente cuando tenga señal.\n\n${fallidos.join('\n')}`,
          );
          return;
        }
      }

      // Las que fallen quedan en cola con su error; la revisión final de borrarEventosYCerrarSesion lo detecta
      await enviarAtencionesPendientes(db, token, sesion);

      await borrarEventosYCerrarSesion();
    } finally {
      cerrandoSesion.current = false;
    }
  }

  /**
   * Último paso del cierre: vuelve a contar en la base (un envío automático o una edición pudieron cambiar
   * algo desde la primera revisión). Solo si la sesión no tiene eventos en curso o por enviar ni atenciones
   * sin enviar se borran sus eventos del teléfono, con sus fotos, y se cierra la sesión; si queda algo, la
   * sesión sigue abierta.
   */
  async function borrarEventosYCerrarSesion() {
    if (!sesion) {
      await signOut();
      return;
    }
    const pendientes = await contarEventosLocales(db, sesion);
    const eventosSinEnviar = pendientes.en_curso + pendientes.por_enviar;
    if (eventosSinEnviar > 0) {
      setEstatus(pendientes.en_curso > 0 ? 'en_curso' : 'por_enviar');
      Alert.alert(
        'No se pudo cerrar la sesión',
        `${eventosSinEnviar === 1 ? 'Hay 1 evento' : `Hay ${eventosSinEnviar} eventos`} sin enviar al centro. ` +
          'Ciérrelos y envíelos antes de cerrar sesión.',
      );
      return;
    }

    const atenciones = await atencionesSinEnviar(db, sesion);
    const atencionesPendientes = [...atenciones.borradores, ...atenciones.enCola];
    if (atencionesPendientes.length > 0) {
      toast.mostrar({ mensaje: 'No se cerró la sesión: hay atenciones sin enviar', icono: 'error' });
      Alert.alert(
        'No se pudo cerrar la sesión',
        `${
          atencionesPendientes.length === 1
            ? 'Hay 1 atención prehospitalaria'
            : `Hay ${atencionesPendientes.length} atenciones prehospitalarias`
        } sin enviar al centro (${numerosEvento(atencionesPendientes)}). ` +
          'Siguen guardadas en el teléfono; termínelas o reintente cuando tenga señal.',
      );
      return;
    }

    try {
      const fotos = await borrarEventosEnviadosDeSesion(db, sesion);
      fotos.forEach(borrarFoto);
    } catch (e) {
      // Ya están en el centro: si no se pudieron borrar, la purga de enviados antiguos los quitará después
      console.warn('[cerrar sesión] no se pudieron borrar los eventos enviados', e instanceof Error ? e.message : e);
    }
    await signOut();
  }

  /**
   * Trae el asignado al dispositivo (la primera vez, con conexión) y abre su formulario. Si aún
   * estaba pendiente, completarlo es llegar al lugar: se registra la llegada en el servidor antes,
   * para que el centro lo vea en curso y la hora de llegada sea la real.
   */
  async function editarAsignado(evento: EventoAsignado) {
    if (!token || !sesion) return;
    try {
      if (evento.estado === EstadoEventoValue.Pendiente) {
        await iniciarEvento(token, evento.id).catch((error) => {
          // Sin red tampoco se puede traer: que lo diga el paso siguiente. Otro rechazo (p. ej. ya
          // estaba en curso) no impide completarlo; al enviarlo, la API aplica la llegada si falta.
          if (error instanceof ApiError && error.status === NETWORK_ERROR_STATUS) throw error;
        });
      }
      const localId = await abrirAsignadoEnDispositivo(db, token, sesion, evento.id);
      router.push({ pathname: '/events/[id]', params: { id: String(localId) } });
    } catch (error) {
      Alert.alert('No se pudo abrir el evento', describirError(error));
      throw error;
    }
  }

  /** Borra del teléfono un evento propio sin enviar (registrado por error o duplicado). */
  function descartar(item: EventoLocalListItem) {
    if (!sesion) return;
    Alert.alert(
      '¿Descartar el evento?',
      'Se borrará de este teléfono con sus vehículos, personas y fotos. No se enviará al centro y no se puede deshacer.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Descartar',
          style: 'destructive',
          onPress: () =>
            void descartarEventoLocal(db, item.localId, sesion)
              .then((fotos) => {
                fotos.forEach(borrarFoto);
                toast.mostrar({ mensaje: 'Evento descartado', icono: 'exito' });
              })
              .catch((error) => Alert.alert('No se pudo descartar', describirError(error)))
              .finally(refetchAll),
        },
      ],
    );
  }

  async function cerrar(item: EventoLocalListItem, tipoCierreId: number) {
    const yaCerrado = item.estatus === 'por_enviar';
    await cerrarEventoLocal(db, item.localId, tipoCierreId);
    if (!yaCerrado) toast.mostrar({ mensaje: 'Evento cerrado: está en «Por enviar»', icono: 'exito', accion: { label: 'Ver', onPress: () => setEstatus('por_enviar') } });
    refetchAll();
  }

  async function enviar(item: EventoLocalListItem) {
    if (!token || !sesion) return;
    try {
      const resultado = await enviarEventoLocal(db, token, sesion, item.localId);
      toast.mostrar({
        mensaje: resultado.esDuplicado ? `El evento No. ${resultado.id} ya estaba en el centro` : `Enviado como evento No. ${resultado.id}`,
        icono: 'exito',
      });
    } catch (error) {
      // Sin red basta un aviso breve con "Reintentar" (el motivo queda en la tarjeta); un rechazo
      // de la API se muestra completo porque dice qué corregir
      if (esErrorDeRed(error))
        toast.mostrar({ mensaje: 'Sin conexión: el evento sigue en el teléfono', icono: 'error', accion: { label: 'Reintentar', onPress: () => void enviar(item).catch(() => {}) } });
      else Alert.alert('No se pudo enviar', describirError(error));
      throw error;
    } finally {
      refetchAll();
    }
  }

  // Al volver del formulario (u otra pantalla) se recarga: el evento recién guardado debe aparecer
  const primerEnfoque = useRef(true);
  useFocusEffect(
    useCallback(() => {
      // El primer enfoque es la carga inicial (ya la hacen los efectos de arriba)
      const pestana = tomarPestanaInicio();
      if (pestana) setEstatus(pestana);
      if (primerEnfoque.current) {
        primerEnfoque.current = false;
        return;
      }
      setRefreshNonce((n) => n + 1);
    }, []),
  );
  const isRefreshing = isLoadingResumen || eventsState.status === 'loading';
  // Los que ya están en el dispositivo se editan, cierran y envían desde la lista de eventos
  const pendientesDeEditar = asignados?.filter((a) => !enDispositivo.includes(a.id)) ?? [];
  // Sin agente o unidad no hay de quién listar eventos (no debería pasar en una sesión móvil)
  const listado: EventsState = sesion
    ? eventsState
    : { status: 'error', message: 'La sesión no tiene agente o unidad: vuelva a iniciar sesión.' };

  return (
    <SafeAreaView style={styles.flex} edges={['top']}>
      <ScreenHeader
        title="Inicio"
        right={
          <>
            <IconButton icon="recargar" label="Actualizar" onPress={refetchAll} />
            <IconButton icon="salir" label="Cerrar sesión" onPress={pedirCierreSesion} />
          </>
        }
      />

      {!isConnected && (
        <View style={styles.sinConexion} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Icon name="sinSenal" color={Palette.white} size={20} />
          <Text style={styles.sinConexionTexto}>
            Sin conexión. Puede registrar y cerrar eventos; se envían solos al volver la señal.
          </Text>
        </View>
      )}

      <FlatList
        data={listado.status === 'ready' ? listado.items : []}
        keyExtractor={(item) => String(item.localId)}
        contentContainerStyle={styles.listContent}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={refetchAll} />}
        ListHeaderComponent={
          <View style={styles.listHeader}>
            {!!session && (
              <UnitSummaryCard
                institucion={session.agente.institucion}
                rango={session.agente.rango}
                nombre={session.agente.nombre}
                ficha={session.agente.ficha}
                componente={session.agente.componente ? describirAgente(session.agente.componente) : null}
                denominacion={denominacion}
                resumen={resumen}
                isLoadingResumen={isLoadingResumen}
                // Los asignados ya cuentan en el resumen (los creó el centro): solo faltan los propios
                pendientesLocales={conteo ? Math.max(0, conteo.en_curso + conteo.por_enviar - enDispositivo.length) : 0}
                onVerEstadisticas={() => router.push('/estadisticas')}
              />
            )}
            {!!token && <AvisoVencimiento token={token} />}
            {!!token && <EstadoUbicacion token={token} />}
            {!!sesion && <PendientesOtrasSesiones db={db} sesion={sesion} version={refreshNonce} />}
            {!!token && pendientesDeEditar.length > 0 && (
              <View style={styles.asignados}>
                <Text style={styles.asignadosTitulo}>
                  Asignados por el centro ({pendientesDeEditar.length}){estadoAvisos !== 'conectado' ? ' · avisos sin conexión' : ''}
                </Text>
                {pendientesDeEditar.map((evento) => (
                  <EventoAsignadoCard
                    key={evento.id}
                    evento={evento}
                    agentes={agentesUnidad}
                    onIniciar={() => operarAsignado(() => iniciarEvento(token, evento.id), 'No se pudo registrar la llegada')}
                    onCompletar={(tipoCierreId) =>
                      operarAsignado(() => completarEvento(token, evento.id, { tipoCierreId }), 'No se pudo cerrar el evento')
                    }
                    onCambiarAgente={(id) => operarAsignado(() => cambiarAgenteEvento(token, evento.id, id), 'No se pudo cambiar el agente')}
                    onEditar={() => editarAsignado(evento)}
                    onConfirmarLlegadaApoyo={() =>
                      operarAsignado(() => confirmarLlegadaApoyo(token, evento.id), 'No se pudo registrar la llegada')
                    }
                    onEnCamino={() => operarAsignado(() => marcarEnCamino(token, evento.id), 'No se pudo avisar que va en camino')}
                    onPedirApoyo={
                      evento.estado !== EstadoEventoValue.Completado
                        ? () => setPedidoApoyo({ serverId: evento.id, localId: null })
                        : undefined
                    }
                    onAtender={esAmbulancia ? () => abrirAtencion(evento.id) : undefined}
                    onRetirarApoyo={() => operarAsignado(() => retirarApoyo(token, evento.id), 'No se pudo finalizar el apoyo')}
                    apoyo={accionesApoyo(evento.id, null)}
                    onRegistrarServicioGrua={async (servicio) => {
                      await registrarServicioGrua(token, evento.id, servicio);
                      toast.mostrar({ mensaje: 'Remolque registrado', icono: 'exito' });
                    }}
                  />
                ))}
              </View>
            )}
            <SegmentedControl
              options={ESTATUS.map((e) => ({
                label: conteo?.[e] ? `${ESTATUS_LOCAL_LABELS[e]} (${conteo[e]})` : ESTATUS_LOCAL_LABELS[e],
                value: e,
              }))}
              value={estatus}
              onChange={setEstatus}
            />
            {estatus === 'por_enviar' && (conteo?.por_enviar ?? 0) >= 2 && (
              <Button
                label={`Enviar todos (${conteo!.por_enviar})`}
                icon="enviar"
                onPress={() => void enviarTodos()}
                loading={enviandoTodos}
                disabled={!isConnected}
              />
            )}
            {estatus === 'enviado' && (
              <Text style={styles.nota}>Se muestran los enviados de los últimos 7 días; los anteriores ya están en el centro.</Text>
            )}
          </View>
        }
        renderItem={({ item }) => (
          <EventCard
            item={item}
            agenteAtiende={agenteQueAtiende(item.agenteAtiendeId)}
            onEditar={() => router.push({ pathname: '/events/[id]', params: { id: String(item.localId) } })}
            onCerrar={(tipoCierreId) => cerrar(item, tipoCierreId)}
            onEnviar={() => enviar(item)}
            onDescartar={item.serverId == null ? () => descartar(item) : undefined}
            onPedirApoyo={() => setPedidoApoyo({ serverId: item.serverId, localId: item.localId })}
            servidor={item.serverId != null ? asignados?.find((a) => a.id === item.serverId) : null}
            apoyo={item.serverId != null ? accionesApoyo(item.serverId, item.localId) : undefined}
          />
        )}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        ListFooterComponent={<Text style={styles.version}>Versión {VERSION_APP}</Text>}
        ListEmptyComponent={
          listado.status === 'loading' ? (
            <ActivityIndicator style={styles.loader} color={Palette.primary[500]} />
          ) : listado.status === 'error' ? (
            <View style={styles.errorState}>
              <EmptyState icon="alerta" title="No se pudo cargar" description={listado.message} />
              <Button label="Reintentar" variant="ghost" onPress={refetchAll} />
            </View>
          ) : (
            <EmptyState icon="vacio" title="No hay eventos" description={SIN_EVENTOS[estatus]} />
          )
        }
      />

      <Fab icon="agregar" label="Nuevo evento" onPress={() => setEligiendoTipo(true)} />

      <TipoRegistroSheet
        visible={eligiendoTipo}
        onClose={() => setEligiendoTipo(false)}
        onElegir={(tipo) => {
          setEligiendoTipo(false);
          router.push(tipo === 'accidente' ? '/events/accidente' : '/events/new');
        }}
      />

      <SolicitarApoyoSheet
        visible={!!pedidoApoyo}
        eventoId={pedidoApoyo?.serverId ?? null}
        onClose={() => setPedidoApoyo(null)}
        onConfirm={confirmarPedidoApoyo}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    backgroundColor: Palette.neutral[50],
  },
  sinConexion: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: Palette.neutral[800],
  },
  sinConexionTexto: {
    flex: 1,
    color: Palette.white,
    fontSize: 13,
    fontWeight: '600',
  },
  nota: {
    fontSize: 12,
    color: Palette.neutral[500],
  },
  listContent: {
    padding: 16,
    paddingBottom: 100,
    flexGrow: 1,
  },
  version: {
    fontSize: 12,
    color: Palette.neutral[500],
    textAlign: 'center',
    marginTop: 24,
  },
  listHeader: {
    gap: 14,
    marginBottom: 16,
  },
  asignados: {
    gap: 10,
  },
  asignadosTitulo: {
    fontSize: 13,
    fontWeight: '800',
    color: Palette.warning[900],
    textTransform: 'uppercase',
  },
  separator: {
    height: 10,
  },
  loader: {
    paddingVertical: 32,
  },
  errorState: {
    alignItems: 'center',
    gap: 8,
  },
});
