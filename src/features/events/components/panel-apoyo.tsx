import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Palette } from '@/constants/colors';
import type { ApoyoEnEvento, EventoAsignado } from '@/features/events/asignados/api';
import { EstadoEventoValue, TIPO_APOYO_LABELS, TipoApoyoValue } from '@/features/events/types';

const ROL_PRINCIPAL = 1;

type PanelApoyoProps = {
  /** El evento como lo tiene la central (estado, apoyos). */
  evento: EventoAsignado;
  /** En curso → En espera de apoyo (la unidad da seguridad mientras llega). */
  onEsperar: () => Promise<void>;
  /** En espera → En curso, sin esperar más. */
  onReanudar: () => Promise<void>;
  /** Entrega el evento a la ambulancia que ya llegó: ella lo cierra y esta unidad queda libre. */
  onEntregar: (apoyo: ApoyoEnEvento) => Promise<void>;
};

const nombre = (a: ApoyoEnEvento) => (a.tipoApoyo ? TIPO_APOYO_LABELS[a.tipoApoyo] : 'unidad');
const mayuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Para la unidad principal de un evento que la central ya tiene: qué apoyo viene o ya llegó y las acciones
 * de ese momento. Mientras espera la grúa o la ambulancia marca «Esperando apoyo» (la central ve que la
 * unidad da seguridad en el lugar); cuando la ambulancia llega, le entrega el evento.
 */
export function PanelApoyo({ evento, onEsperar, onReanudar, onEntregar }: PanelApoyoProps) {
  const [ocupado, setOcupado] = useState(false);
  if (evento.rol !== ROL_PRINCIPAL || evento.estado === EstadoEventoValue.Completado) return null;

  const apoyos = evento.apoyos ?? [];
  const pendientes = (evento.apoyosPendientes ?? []).map((t) => TIPO_APOYO_LABELS[t]);
  const enCamino = apoyos.filter((a) => !a.llego);
  const ambulanciasEnLugar = apoyos.filter((a) => a.llego && a.tipoApoyo === TipoApoyoValue.Ambulancia);
  const esperando = evento.estado === EstadoEventoValue.EnEsperaApoyo;
  const puedeEsperar = evento.estado === EstadoEventoValue.EnCurso && (pendientes.length > 0 || enCamino.length > 0);

  if (!esperando && !puedeEsperar && ambulanciasEnLugar.length === 0 && apoyos.length === 0) return null;

  async function ejecutar(accion: () => Promise<void>) {
    setOcupado(true);
    try {
      await accion();
    } catch {
      // Quien llama muestra el error
    } finally {
      setOcupado(false);
    }
  }

  function entregar(apoyo: ApoyoEnEvento) {
    Alert.alert(
      `¿Entregar el evento a ${apoyo.ficha}?`,
      `La ${nombre(apoyo)} queda como responsable del evento No. ${evento.id} y lo cierra (traslado o estabilización). ` +
        'Antes se envía lo que haya registrado; su unidad queda libre para otro evento.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Entregar', onPress: () => void ejecutar(() => onEntregar(apoyo)) },
      ],
    );
  }

  return (
    <View style={styles.panel}>
      {pendientes.length > 0 && <Text style={styles.linea}>Pedido, sin designar aún: {pendientes.join(' y ')}.</Text>}
      {apoyos.map((a) => (
        <Text key={a.unidadId} style={styles.linea}>
          {mayuscula(nombre(a))} {a.ficha}: {a.llego ? 'en el lugar' : 'en camino'}
        </Text>
      ))}
      {esperando && (
        <Text style={styles.esperando}>
          Esperando apoyo: la central sabe que su unidad da seguridad en el lugar. Vuelve a «en curso» sola cuando llegue.
        </Text>
      )}

      {puedeEsperar && (
        <Button label="Esperando apoyo" variant="outline" loading={ocupado} onPress={() => void ejecutar(onEsperar)} />
      )}
      {esperando && (
        <Button label="Reanudar sin esperar" variant="ghost" loading={ocupado} onPress={() => void ejecutar(onReanudar)} />
      )}
      {ambulanciasEnLugar.map((a) => (
        <Button
          key={a.unidadId}
          label={`Entregar a la ambulancia ${a.ficha}`}
          icon="ambulancia"
          loading={ocupado}
          onPress={() => entregar(a)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  linea: {
    fontSize: 13,
    color: Palette.neutral[700],
  },
  esperando: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.accent[800],
    backgroundColor: Palette.accent[50],
    padding: 10,
    borderRadius: 10,
  },
});
