import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';
import { Palette } from '@/constants/colors';
import { TipoApoyoValue, type TipoApoyo } from '@/features/events/types';

import { formatEntero } from '../form';
import { LIMITES } from '../types';

type SolicitarApoyoSheetProps = {
  visible: boolean;
  /** Número del evento en el centro, si ya lo tiene (solo para el texto). */
  eventoId: number | null;
  onClose: () => void;
  /** Envía el pedido. Si lanza un error, se muestra y la hoja sigue abierta. */
  onConfirm: (datos: { tipo: TipoApoyo; cantidadPacientes: number | null; comentario: string | null }) => Promise<void>;
};

const TEXTOS: Record<TipoApoyo, { titulo: string; explicacion: string; ejemplo: string }> = {
  [TipoApoyoValue.Ambulancia]: {
    titulo: 'Pedir ambulancia',
    explicacion: 'Prehospitalaria recibe el pedido, coordina con el personal y designa la ambulancia, que llega con la ubicación del evento.',
    ejemplo: 'Ej. dos heridos, uno inconsciente; conductor atrapado',
  },
  [TipoApoyoValue.Grua]: {
    titulo: 'Pedir grúa',
    explicacion: 'El call center recibe el pedido y designa la grúa, que llega con la ubicación del evento.',
    ejemplo: 'Ej. vehículo volcado en el carril derecho; camión pesado',
  },
};

/**
 * La unidad en campo pide apoyo para el evento: una ambulancia (p. ej. un accidente con heridos; la
 * designa Prehospitalaria) o una grúa (la designa el call center). Requiere conexión.
 */
export function SolicitarApoyoSheet({ visible, eventoId, onClose, onConfirm }: SolicitarApoyoSheetProps) {
  const [tipo, setTipo] = useState<TipoApoyo>(TipoApoyoValue.Ambulancia);
  const [pacientes, setPacientes] = useState('');
  const [comentario, setComentario] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const esAmbulancia = tipo === TipoApoyoValue.Ambulancia;
  const textos = TEXTOS[tipo];

  const limpiar = () => {
    setTipo(TipoApoyoValue.Ambulancia);
    setPacientes('');
    setComentario('');
    setError(null);
  };

  const cerrar = () => {
    if (enviando) return;
    limpiar();
    onClose();
  };

  async function confirmar() {
    const cantidad = esAmbulancia && pacientes ? Number(pacientes) : null;
    if (cantidad !== null && (cantidad < 1 || cantidad > LIMITES.maxPacientesSolicitud)) {
      setError(`La cantidad de pacientes debe estar entre 1 y ${LIMITES.maxPacientesSolicitud}.`);
      return;
    }
    setEnviando(true);
    setError(null);
    try {
      await onConfirm({ tipo, cantidadPacientes: cantidad, comentario: comentario.trim() || null });
      limpiar();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo pedir el apoyo.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={cerrar} transparent>
      <View style={styles.overlay}>
        <SafeAreaView style={styles.sheet} edges={['bottom']}>
          <View style={styles.header}>
            <Text style={styles.title}>Pedir apoyo</Text>
            <Pressable accessibilityRole="button" onPress={cerrar} hitSlop={12} disabled={enviando}>
              <Text style={styles.close}>Cancelar</Text>
            </Pressable>
          </View>

          <View style={styles.tipos} accessibilityRole="radiogroup" accessibilityLabel="Tipo de apoyo">
            <Chip label="Ambulancia" selected={esAmbulancia} onPress={() => !enviando && setTipo(TipoApoyoValue.Ambulancia)} />
            <Chip label="Grúa" selected={!esAmbulancia} onPress={() => !enviando && setTipo(TipoApoyoValue.Grua)} />
          </View>

          <Text style={styles.subtitle}>
            {eventoId ? `Evento No. ${eventoId}. ` : ''}
            {textos.explicacion}
          </Text>

          {esAmbulancia && (
            <TextField
              label="Pacientes (aproximado)"
              placeholder="Ej. 2"
              keyboardType="number-pad"
              value={pacientes}
              onChangeText={(v) => setPacientes(formatEntero(v, 2))}
              editable={!enviando}
            />
          )}
          <TextField
            label="Situación (opcional)"
            placeholder={textos.ejemplo}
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

          <Button
            label={textos.titulo}
            icon={esAmbulancia ? 'ambulancia' : 'grua'}
            variant="danger"
            onPress={confirmar}
            loading={enviando}
          />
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
  tipos: { flexDirection: 'row', gap: 8 },
  subtitle: { fontSize: 13, fontWeight: '600', lineHeight: 18, color: Palette.neutral[600] },
  multilinea: { minHeight: 72, textAlignVertical: 'top' },
  error: { fontSize: 13, fontWeight: '600', color: Palette.danger[600] },
});
