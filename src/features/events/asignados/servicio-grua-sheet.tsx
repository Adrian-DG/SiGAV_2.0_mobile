import * as Crypto from 'expo-crypto';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Palette } from '@/constants/colors';
import { describirError } from '@/features/events/local/enviar-evento';

import type { ServicioGruaRequest } from './api';

type ServicioGruaSheetProps = {
  visible: boolean;
  eventoId: number;
  onClose: () => void;
  /** Registra el remolque en la central. Si lanza, el error se muestra y la hoja sigue abierta. */
  onConfirm: (servicio: ServicioGruaRequest) => Promise<void>;
};

const vacio = { placa: '', vehiculo: '', destino: '', comentario: '' };

/**
 * La grúa registra el remolque: qué vehículo se llevó (placa o descripción) y a dónde. Se puede registrar
 * más de uno por evento. El requestId se mantiene mientras la hoja está abierta: si la respuesta no llega y
 * el agente reintenta, la central no lo duplica.
 */
export function ServicioGruaSheet({ visible, eventoId, onClose, onConfirm }: ServicioGruaSheetProps) {
  const [datos, setDatos] = useState(vacio);
  const [requestId, setRequestId] = useState(() => Crypto.randomUUID());
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const limpio = (s: string) => s.trim() || null;
  const valido = (!!limpio(datos.placa) || !!limpio(datos.vehiculo)) && !!limpio(datos.destino);

  function cerrar() {
    if (enviando) return;
    setError(null);
    onClose();
  }

  async function registrar() {
    if (!valido) return;
    setEnviando(true);
    setError(null);
    try {
      await onConfirm({
        placa: limpio(datos.placa)?.toUpperCase() ?? null,
        vehiculo: limpio(datos.vehiculo),
        destino: datos.destino.trim(),
        comentario: limpio(datos.comentario),
        requestId,
      });
      // Registrado: el próximo es otro remolque
      setDatos(vacio);
      setRequestId(Crypto.randomUUID());
      onClose();
    } catch (err) {
      setError(describirError(err));
    } finally {
      setEnviando(false);
    }
  }

  const campo = (k: keyof typeof vacio) => ({
    value: datos[k],
    onChangeText: (v: string) => setDatos((d) => ({ ...d, [k]: v })),
    editable: !enviando,
  });

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={cerrar} transparent>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SafeAreaView style={styles.sheet} edges={['bottom']}>
          <View style={styles.header}>
            <Text style={styles.title}>Registrar remolque</Text>
            <Pressable accessibilityRole="button" onPress={cerrar} hitSlop={12} disabled={enviando}>
              <Text style={styles.cancelar}>Cancelar</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.campos} keyboardShouldPersistTaps="handled">
            <Text style={styles.subtitle}>Evento No. {eventoId}. Indique la placa o, si no tiene, cómo es el vehículo.</Text>
            <TextField label="Placa" autoCapitalize="characters" autoCorrect={false} maxLength={20} {...campo('placa')} />
            <TextField label="Vehículo (si no tiene placa)" placeholder="Ej.: Toyota Corolla gris" maxLength={200} {...campo('vehiculo')} />
            <TextField label="Destino" placeholder="Ej.: Taller, depósito, residencia del dueño" maxLength={200} {...campo('destino')} />
            <TextField label="Comentario (opcional)" multiline maxLength={500} {...campo('comentario')} />
            {!!error && (
              <Text style={styles.error} accessibilityRole="alert">
                {error}
              </Text>
            )}
          </ScrollView>
          <Button label="Registrar remolque" icon="grua" onPress={registrar} loading={enviando} disabled={!valido} />
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: Palette.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    gap: 14,
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: Palette.neutral[900],
  },
  cancelar: {
    fontSize: 15,
    fontWeight: '700',
    color: Palette.primary[600],
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.neutral[600],
  },
  campos: {
    gap: 12,
  },
  error: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.danger[600],
  },
});
