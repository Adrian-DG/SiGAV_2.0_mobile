import * as Crypto from 'expo-crypto';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { IconButton } from '@/components/ui/icon-button';
import { SelectField, type SelectOption } from '@/components/ui/select-field';
import { TextField } from '@/components/ui/text-field';
import { Palette } from '@/constants/colors';
import { formatEdad } from '@/features/events/form/evento-form';
import { SexoValue, type Sexo } from '@/features/events/types';

import {
  formatDecimal,
  formatEntero,
  formatIdentificacion,
  glasgowTotal,
  gravedadGlasgow,
  nombrePaciente,
  nuevaToma,
  validarPaciente,
  type AtencionForm,
  type FormErrors,
  type PacienteForm,
  type TomaSignosForm,
} from '../form';
import {
  CAUSA_ATENCION,
  DESPACHO,
  GLASGOW_MOTOR,
  GLASGOW_OCULAR,
  GLASGOW_VERBAL,
  LIMITES,
  LLENADO_CAPILAR,
  MOTIVO_NO_TRASLADO,
  TIPO_ATENCION,
  TipoAtencionValue,
} from '../types';

type AtencionEditorProps = {
  /** null: cerrado. */
  paciente: PacienteForm | null;
  hospitales: SelectOption[];
  /** Médicos y reguladores (personal prehospitalario); vacío sin conexión. */
  personal: SelectOption[];
  cargandoPersonal: boolean;
  onCancelar: () => void;
  onGuardar: (paciente: PacienteForm) => void;
};

const SEXO: Record<number, string> = { [SexoValue.Masculino]: 'Masculino', [SexoValue.Femenino]: 'Femenino' };

function hora(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
}

/** Opciones de un mapa como chips (una sola elegida; tocar la elegida no la quita salvo `opcional`). */
function Opciones({
  mapa,
  valor,
  onCambiar,
  opcional = false,
}: {
  mapa: Record<number, string>;
  valor: number | null;
  onCambiar: (v: number | null) => void;
  opcional?: boolean;
}) {
  return (
    <View style={styles.chips}>
      {Object.entries(mapa).map(([id, nombre]) => {
        const n = Number(id);
        return (
          <Chip
            key={id}
            label={nombre}
            selected={valor === n}
            onPress={() => onCambiar(valor === n && opcional ? null : n)}
          />
        );
      })}
    </View>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <View style={styles.seccion}>
      <Text style={styles.seccionTitulo} accessibilityRole="header">
        {titulo}
      </Text>
      {children}
    </View>
  );
}

function Campo({ etiqueta, error, children }: { etiqueta: string; error?: string; children: React.ReactNode }) {
  return (
    <View style={styles.campo}>
      <Text style={styles.etiqueta}>{etiqueta}</Text>
      {children}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

/**
 * Formulario de la atención prehospitalaria de un paciente, a pantalla completa: datos de la persona,
 * despacho y tipo, traslado, signos vitales (varias tomas, con Glasgow y su total), datos clínicos y
 * personal. Valida al guardar (form.ts) y marca los campos con error.
 */
export function AtencionEditor(props: AtencionEditorProps) {
  return (
    <Modal visible={!!props.paciente} animationType="slide" onRequestClose={props.onCancelar}>
      {props.paciente && <Contenido key={props.paciente.key} {...props} paciente={props.paciente} />}
    </Modal>
  );
}

function Contenido({
  paciente: inicial,
  hospitales,
  personal,
  cargandoPersonal,
  onCancelar,
  onGuardar,
}: AtencionEditorProps & { paciente: PacienteForm }) {
  const [p, setP] = useState<PacienteForm>(inicial);
  const [errores, setErrores] = useState<FormErrors>({});
  const [intentado, setIntentado] = useState(false);

  const a = p.atencion;
  const err = (clave: string) => (intentado ? errores[clave] : undefined);

  function cambiar(cambio: Partial<PacienteForm>) {
    const nuevo = { ...p, ...cambio };
    setP(nuevo);
    if (intentado) setErrores(validarPaciente(nuevo));
  }
  const cambiarAtencion = (cambio: Partial<AtencionForm>) => cambiar({ atencion: { ...a, ...cambio } });
  const cambiarToma = (i: number, cambio: Partial<TomaSignosForm>) =>
    cambiarAtencion({ signosVitales: a.signosVitales.map((t, j) => (j === i ? { ...t, ...cambio } : t)) });

  function guardar() {
    const e = validarPaciente(p);
    setIntentado(true);
    setErrores(e);
    if (Object.keys(e).length === 0) onGuardar(p);
  }

  const totalErrores = intentado ? Object.keys(errores).length : 0;

  return (
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <ScreenHeader
        title={nombrePaciente(p)}
        left={<IconButton icon="cerrar" label="Cancelar" onPress={onCancelar} />}
      />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.contenido} keyboardShouldPersistTaps="handled">
          <Seccion titulo="Paciente">
            <View style={styles.fila}>
              <View style={styles.flex}>
                <TextField label="Nombre" value={p.nombre} onChangeText={(v) => cambiar({ nombre: v })} />
              </View>
              <View style={styles.flex}>
                <TextField label="Apellido" value={p.apellido} onChangeText={(v) => cambiar({ apellido: v })} />
              </View>
            </View>
            <TextField
              label="Cédula o pasaporte (opcional)"
              value={p.identificacion}
              autoCapitalize="characters"
              onChangeText={(v) => cambiar({ identificacion: formatIdentificacion(v) })}
            />
            <View style={styles.fila}>
              <View style={styles.flex}>
                <Campo etiqueta="Sexo">
                  <Opciones
                    mapa={SEXO}
                    valor={p.sexo === SexoValue.NoIndicado ? null : p.sexo}
                    opcional
                    onCambiar={(v) => cambiar({ sexo: (v ?? SexoValue.NoIndicado) as Sexo })}
                  />
                </Campo>
              </View>
              <View style={styles.edad}>
                <TextField
                  label="Edad"
                  keyboardType="number-pad"
                  value={p.edad}
                  errorText={err('edad')}
                  onChangeText={(v) => cambiar({ edad: formatEdad(v) })}
                />
              </View>
            </View>
          </Seccion>

          <Seccion titulo="Despacho">
            <Campo etiqueta="Despachado por" error={err('atencion.despachadoPor')}>
              <Opciones mapa={DESPACHO} valor={a.despachadoPor} onCambiar={(v) => cambiarAtencion({ despachadoPor: v })} />
            </Campo>
            <Campo etiqueta="Tipo de atención" error={err('atencion.tipoAtencion')}>
              <Opciones mapa={TIPO_ATENCION} valor={a.tipoAtencion} onCambiar={(v) => cambiarAtencion({ tipoAtencion: v })} />
            </Campo>
            {a.tipoAtencion === TipoAtencionValue.EventoEspecial && (
              <TextField
                label="Nombre del evento especial"
                value={a.nombreEventoEspecial}
                maxLength={LIMITES.textoCorto}
                errorText={err('atencion.nombreEventoEspecial')}
                onChangeText={(v) => cambiarAtencion({ nombreEventoEspecial: v })}
              />
            )}
            <Campo etiqueta="Causa" error={err('atencion.causa')}>
              <Opciones mapa={CAUSA_ATENCION} valor={a.causa} onCambiar={(v) => cambiarAtencion({ causa: v })} />
            </Campo>
          </Seccion>

          <Seccion titulo="Traslado">
            <Campo etiqueta="¿Fue trasladado?" error={err('atencion.fueTrasladado')}>
              <Opciones
                mapa={{ 1: 'Sí, a un centro de salud', 0: 'No' }}
                valor={a.fueTrasladado == null ? null : a.fueTrasladado ? 1 : 0}
                onCambiar={(v) => cambiarAtencion({ fueTrasladado: v == null ? null : v === 1 })}
              />
            </Campo>
            {a.fueTrasladado === true && (
              <>
                <SelectField
                  label="Centro de salud"
                  placeholder={hospitales.length ? 'Seleccionar' : 'Sin hospitales descargados'}
                  options={hospitales}
                  value={a.hospitalId}
                  errorText={err('atencion.hospitalId')}
                  onChange={(v) => cambiarAtencion({ hospitalId: v })}
                />
                <TextField
                  label="Recibido por (opcional)"
                  placeholder="Médico o personal que recibió al paciente"
                  value={a.recibidoPor}
                  maxLength={LIMITES.textoCorto}
                  onChangeText={(v) => cambiarAtencion({ recibidoPor: v })}
                />
              </>
            )}
            {a.fueTrasladado === false && (
              <SelectField
                label="Motivo de no traslado"
                options={Object.entries(MOTIVO_NO_TRASLADO).map(([id, nombre]) => ({ id: Number(id), nombre }))}
                value={a.motivoNoTraslado}
                errorText={err('atencion.motivoNoTraslado')}
                onChange={(v) => cambiarAtencion({ motivoNoTraslado: v })}
              />
            )}
          </Seccion>

          <Seccion titulo={`Signos vitales${a.signosVitales.length ? ` (${a.signosVitales.length})` : ''}`}>
            {!!err('atencion.signosVitales') && <Text style={styles.error}>{err('atencion.signosVitales')}</Text>}
            {a.signosVitales.map((t, i) => (
              <Toma
                key={t.key}
                toma={t}
                numero={i + 1}
                error={(campo) => err(`atencion.signos.${i}.${campo}`)}
                onCambiar={(c) => cambiarToma(i, c)}
                onQuitar={() => cambiarAtencion({ signosVitales: a.signosVitales.filter((_, j) => j !== i) })}
              />
            ))}
            {a.signosVitales.length < LIMITES.maxTomas && (
              <Button
                label={a.signosVitales.length ? 'Agregar otra toma' : 'Registrar signos vitales'}
                icon="signosVitales"
                variant="outline"
                onPress={() => cambiarAtencion({ signosVitales: [...a.signosVitales, nuevaToma(Crypto.randomUUID())] })}
              />
            )}
          </Seccion>

          <Seccion titulo="Evaluación clínica">
            {(
              [
                ['antecedentes', 'Antecedentes', 'Alergias, enfermedades, medicamentos…'],
                ['hallazgosPositivos', 'Hallazgos positivos', 'Lo encontrado al examinar al paciente'],
                ['diagnosticoPresuntivo', 'Diagnóstico presuntivo', ''],
                ['procedimientosRealizados', 'Procedimientos realizados', 'Inmovilización, vía periférica, oxígeno…'],
                ['insumosUtilizados', 'Insumos utilizados', ''],
              ] as const
            ).map(([campo, etiqueta, placeholder]) => (
              <TextField
                key={campo}
                label={etiqueta}
                placeholder={placeholder}
                value={a[campo]}
                multiline
                maxLength={LIMITES.textoLargo}
                errorText={err(`atencion.${campo}`)}
                style={styles.multilinea}
                onChangeText={(v) => cambiarAtencion({ [campo]: v })}
              />
            ))}
          </Seccion>

          <Seccion titulo="Personal">
            <SelectField
              label="Médico (opcional)"
              placeholder={personal.length || cargandoPersonal ? 'Seleccionar' : 'Requiere conexión'}
              options={personal}
              loading={cargandoPersonal}
              value={a.medicoAgenteId}
              onChange={(v) => cambiarAtencion({ medicoAgenteId: v })}
            />
            <SelectField
              label="Regulador (opcional)"
              placeholder={personal.length || cargandoPersonal ? 'Seleccionar' : 'Requiere conexión'}
              options={personal}
              loading={cargandoPersonal}
              value={a.reguladorAgenteId}
              onChange={(v) => cambiarAtencion({ reguladorAgenteId: v })}
            />
          </Seccion>
        </ScrollView>

        <View style={styles.pie}>
          {totalErrores > 0 && (
            <Text style={styles.error} accessibilityRole="alert">
              Revise {totalErrores === 1 ? 'el campo marcado' : `los ${totalErrores} campos marcados`}.
            </Text>
          )}
          <Button label="Guardar atención" icon="check" onPress={guardar} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Toma({
  toma: t,
  numero,
  error,
  onCambiar,
  onQuitar,
}: {
  toma: TomaSignosForm;
  numero: number;
  error: (campo: string) => string | undefined;
  onCambiar: (c: Partial<TomaSignosForm>) => void;
  onQuitar: () => void;
}) {
  const total = glasgowTotal(t);
  const gravedad = total ? gravedadGlasgow(total) : null;
  const num = (campo: keyof TomaSignosForm, etiqueta: string, max = 3) => (
    <View style={styles.numero}>
      <TextField
        label={etiqueta}
        keyboardType="number-pad"
        value={t[campo] as string}
        errorText={error(campo)}
        onChangeText={(v) => onCambiar({ [campo]: formatEntero(v, max) })}
      />
    </View>
  );

  return (
    <View style={styles.toma}>
      <View style={styles.tomaHeader}>
        <Text style={styles.tomaTitulo}>
          Toma {numero} · {hora(t.tomadaUtc)}
        </Text>
        <Button label="Quitar" icon="quitar" variant="ghost" onPress={onQuitar} />
      </View>
      {!!error('toma') && <Text style={styles.error}>{error('toma')}</Text>}
      {!!error('tomadaUtc') && <Text style={styles.error}>{error('tomadaUtc')}</Text>}
      <View style={styles.grid}>
        {num('frecuenciaCardiaca', 'FC (lpm)')}
        {num('frecuenciaRespiratoria', 'FR (rpm)', 2)}
        {num('tensionSistolica', 'TA sistólica')}
        {num('tensionDiastolica', 'TA diastólica')}
        {num('saturacionOxigeno', 'SatO₂ (%)')}
        <View style={styles.numero}>
          <TextField
            label="Temp. (°C)"
            keyboardType="decimal-pad"
            value={t.temperatura}
            errorText={error('temperatura')}
            onChangeText={(v) => onCambiar({ temperatura: formatDecimal(v) })}
          />
        </View>
        {num('glucemia', 'Glucemia (mg/dL)', 4)}
      </View>
      <Campo etiqueta="Llenado capilar">
        <Opciones mapa={LLENADO_CAPILAR} valor={t.llenadoCapilar} opcional onCambiar={(v) => onCambiar({ llenadoCapilar: v })} />
      </Campo>

      <View style={styles.glasgowHeader}>
        <Text style={styles.etiqueta}>Escala de Glasgow</Text>
        {total !== null && (
          <Text
            style={[
              styles.glasgowTotal,
              gravedad === 'grave' ? styles.grave : gravedad === 'moderado' ? styles.moderado : styles.leve,
            ]}>
            {total}/15 · {gravedad}
          </Text>
        )}
      </View>
      {!!error('glasgow') && <Text style={styles.error}>{error('glasgow')}</Text>}
      {(
        [
          ['glasgowOcular', 'Apertura ocular', GLASGOW_OCULAR],
          ['glasgowVerbal', 'Respuesta verbal', GLASGOW_VERBAL],
          ['glasgowMotor', 'Respuesta motora', GLASGOW_MOTOR],
        ] as const
      ).map(([campo, etiqueta, mapa]) => (
        <SelectField
          key={campo}
          label={etiqueta}
          placeholder="Sin evaluar"
          options={Object.entries(mapa)
            .map(([id, nombre]) => ({ id: Number(id), nombre: `${id} · ${nombre}` }))
            .sort((x, y) => y.id - x.id)}
          value={t[campo]}
          onChange={(v) => onCambiar({ [campo]: v })}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: Palette.neutral[50] },
  contenido: { padding: 16, gap: 16, paddingBottom: 32 },
  seccion: {
    backgroundColor: Palette.white,
    borderRadius: 16,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: Palette.neutral[100],
  },
  seccionTitulo: { fontSize: 13, fontWeight: '800', color: Palette.neutral[500], textTransform: 'uppercase' },
  campo: { gap: 6 },
  etiqueta: { fontSize: 15, fontWeight: '600', color: Palette.neutral[700] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  fila: { flexDirection: 'row', gap: 12 },
  edad: { width: 96 },
  multilinea: { minHeight: 64, textAlignVertical: 'top' },
  toma: {
    gap: 10,
    borderWidth: 1,
    borderColor: Palette.neutral[200],
    borderRadius: 12,
    padding: 12,
  },
  tomaHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tomaTitulo: { fontSize: 15, fontWeight: '800', color: Palette.neutral[900] },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  numero: { width: '47%' },
  glasgowHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  glasgowTotal: { fontSize: 14, fontWeight: '800', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  leve: { backgroundColor: Palette.success[100], color: Palette.success[800] },
  moderado: { backgroundColor: Palette.warning[100], color: Palette.warning[900] },
  grave: { backgroundColor: Palette.danger[100], color: Palette.danger[700] },
  pie: {
    gap: 8,
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: Palette.neutral[100],
    backgroundColor: Palette.white,
  },
  error: { fontSize: 13, fontWeight: '600', color: Palette.danger[600] },
});
