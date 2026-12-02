import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Palette } from '@/constants/colors';

import { formatEntero } from '../form';
import { LIMITES } from '../types';

type SolicitarAmbulanciaSheetProps = {
  visible: boolean;
  /** Número del evento en el centro, si ya lo tiene (solo para el texto). */
  eventoId: number | null;
  onClose: () => void;
  /** Envía el pedido. Si lanza un error, se muestra y la hoja sigue abierta. */
  onConfirm: (datos: { cantidadPacientes: number | null; comentario: string | null }) => Promise<void>;
};

/**
 * La unidad en campo pide a la central una ambulancia para el evento (p. ej. un accidente con
 * heridos). La central coordina con el personal y designa una o varias; requiere conexión.
 */
export function SolicitarAmbulanciaSheet({ visible, eventoId, onClose, onConfirm }: SolicitarAmbulanciaSheetProps) {
  const [pacientes, setPacientes] = useState('');
  const [comentario, setComentario] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cerrar = () => {
    if (enviando) return;
    setPacientes('');
    setComentario('');
    setError(null);
    onClose();
  };

  async function confirmar() {
    const cantidad = pacientes ? Number(pacientes) : null;
    if (cantidad !== null && (cantidad < 1 || cantidad > LIMITES.maxPacientesSolicitud)) {
      setError(`La cantidad de pacientes debe estar entre 1 y ${LIMITES.maxPacientesSolicitud}.`);
      return;
    }
    setEnviando(true);
    setError(null);
    try {
      await onConfirm({ cantidadPacientes: cantidad, comentario: comentario.trim() || null });
      setPacientes('');
      setComentario('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo pedir la ambulancia.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={cerrar} transparent>
      <View style={styles.overlay}>
        <SafeAreaView style={styles.sheet} edges={['bottom']}>
          <View style={styles.header}>
            <Text style={styles.title}>Pedir ambulancia</Text>
            <Pressable accessibilityRole="button" onPress={cerrar} hitSlop={12} disabled={enviando}>
              <Text style={styles.close}>Cancelar</Text>
            </Pressable>
          </View>
          <Text style={styles.subtitle}>
            {eventoId ? `Evento No. ${eventoId}. ` : ''}La central recibe el pedido, coordina con el personal y designa la
            ambulancia, que llega con la ubicación del evento.
          </Text>

          <TextField
            label="Pacientes (aproximado)"
            placeholder="Ej. 2"
            keyboardType="number-pad"
            value={pacientes}
            onChangeText={(v) => setPacientes(formatEntero(v, 2))}
            editable={!enviando}
          />
          <TextField
            label="Situación (opcional)"
            placeholder="Ej. dos heridos, uno inconsciente; conductor atrapado"
            value={comentario}
            onChangeText={setComentario}
            maxLength={LIMITES.comentarioSolicitud}
            multiline
            editable={!enviando}
            style={styles.multilinea}
          />

          {!!error && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}

          <Button label="Pedir ambulancia" icon="ambulancia" variant="danger" onPress={confirmar} loading={enviando} />
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Palette.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    gap: 14,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '800', color: Palette.neutral[900] },
  close: { fontSize: 15, fontWeight: '700', color: Palette.primary[600] },
  subtitle: { fontSize: 13, fontWeight: '600', lineHeight: 18, color: Palette.neutral[600] },
  multilinea: { minHeight: 72, textAlignVertical: 'top' },
  error: { fontSize: 13, fontWeight: '600', color: Palette.danger[600] },
});
