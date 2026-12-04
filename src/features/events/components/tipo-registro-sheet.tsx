import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon, type IconName } from '@/components/ui/icon';
import { Palette } from '@/constants/colors';

export type TipoRegistro = 'accidente' | 'asistencia';

type TipoRegistroSheetProps = {
  visible: boolean;
  onClose: () => void;
  onElegir: (tipo: TipoRegistro) => void;
};

const OPCIONES: { tipo: TipoRegistro; icono: IconName; titulo: string; detalle: string; fondo: string; tinta: string }[] = [
  {
    tipo: 'accidente',
    icono: 'alerta',
    titulo: 'Accidente',
    detalle: 'Aviso rápido a la central: ubicación, personas, descripción y apoyo. Los datos de cada persona y vehículo se completan después.',
    fondo: Palette.danger[50],
    tinta: Palette.danger[700],
  },
  {
    tipo: 'asistencia',
    icono: 'vehiculo',
    titulo: 'Asistencia',
    detalle: 'Neumático, combustible, mecánica… Registre con calma vehículos y personas; puede editarlo antes de enviarlo.',
    fondo: Palette.primary[50],
    tinta: Palette.primary[700],
  },
];

/** Primer paso de un evento nuevo: dos opciones grandes, fáciles de tocar en movimiento. */
export function TipoRegistroSheet({ visible, onClose, onElegir }: TipoRegistroSheetProps) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} transparent>
      <Pressable style={styles.overlay} onPress={onClose} accessibilityLabel="Cerrar">
        <SafeAreaView style={styles.sheet} edges={['bottom']}>
          {/* Los toques dentro de la hoja no la cierran */}
          <Pressable style={styles.contenido} onPress={() => {}} accessible={false}>
            <View style={styles.header}>
              <Text style={styles.title}>¿Qué va a registrar?</Text>
              <Pressable accessibilityRole="button" onPress={onClose} hitSlop={12}>
                <Text style={styles.close}>Cancelar</Text>
              </Pressable>
            </View>
            {OPCIONES.map((o) => (
              <Pressable
                key={o.tipo}
                accessibilityRole="button"
                accessibilityLabel={`${o.titulo}. ${o.detalle}`}
                onPress={() => onElegir(o.tipo)}
                style={({ pressed }) => [styles.opcion, { backgroundColor: o.fondo, borderColor: o.tinta }, pressed && styles.pressed]}>
                <View style={[styles.icono, { backgroundColor: o.tinta }]}>
                  <Icon name={o.icono} color={Palette.white} size={28} />
                </View>
                <View style={styles.textos}>
                  <Text style={[styles.opcionTitulo, { color: o.tinta }]}>{o.titulo}</Text>
                  <Text style={styles.opcionDetalle}>{o.detalle}</Text>
                </View>
              </Pressable>
            ))}
          </Pressable>
        </SafeAreaView>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Palette.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  contenido: { padding: 20, gap: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 20, fontWeight: '800', color: Palette.neutral[900] },
  close: { fontSize: 15, fontWeight: '700', color: Palette.primary[600] },
  opcion: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    minHeight: 96,
    borderRadius: 16,
    borderWidth: 2,
  },
  icono: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  textos: { flex: 1, gap: 4 },
  opcionTitulo: { fontSize: 20, fontWeight: '800' },
  opcionDetalle: { fontSize: 14, lineHeight: 19, color: Palette.neutral[700] },
  pressed: { opacity: 0.75 },
});
