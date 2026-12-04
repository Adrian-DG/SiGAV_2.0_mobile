import { StyleSheet, Text, View } from 'react-native';

import { Palette } from '@/constants/colors';
import { PRIORIDAD_LABELS, PrioridadValue, type Prioridad } from '@/features/events/types';

/**
 * Prioridad del evento (la calcula el servidor; la central puede cambiarla). La normal no se muestra:
 * solo destaca lo que hay que atender primero.
 */
export function PrioridadBadge({ prioridad }: { prioridad?: Prioridad | null }) {
  if (prioridad !== PrioridadValue.Alta && prioridad !== PrioridadValue.Critica) return null;
  const critica = prioridad === PrioridadValue.Critica;

  return (
    <View
      style={[styles.badge, { backgroundColor: critica ? Palette.danger[600] : Palette.warning[100] }]}
      accessibilityLabel={`Prioridad ${PRIORIDAD_LABELS[prioridad].toLowerCase()}`}>
      <Text style={[styles.label, { color: critica ? Palette.white : Palette.warning[900] }]}>
        {critica ? '● ' : ''}
        {PRIORIDAD_LABELS[prioridad]}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  label: {
    fontSize: 12,
    fontWeight: '800',
    textTransform: 'uppercase',
  },
});
