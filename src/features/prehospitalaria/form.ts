/**
 * Formulario de la atención prehospitalaria (sin React, para poder probarlo aislado). Repite las
 * reglas de AtencionPrehospitalariaRequestValidator y del dominio para avisar en el campo exacto antes
 * de enviar; la API las vuelve a comprobar.
 *
 * Los números se guardan como el agente los escribe (texto) y se convierten al enviar.
 */
import { EDAD_MAXIMA, edadONull, formatIdentificacion } from '@/features/events/form/evento-form';
import { RolCiudadanoValue, SexoValue, type RolCiudadano, type Sexo } from '@/features/events/types';

import {
  LIMITES,
  TipoAtencionValue,
  type AtencionDetalle,
  type AtencionPacienteRequest,
  type AtencionPrehospitalariaRequest,
  type SignosVitalesRequest,
} from './types';

export type FormErrors = Partial<Record<string, string>>;

export type TomaSignosForm = {
  key: string;
  /** ISO UTC. */
  tomadaUtc: string;
  frecuenciaCardiaca: string;
  frecuenciaRespiratoria: string;
  tensionSistolica: string;
  tensionDiastolica: string;
  saturacionOxigeno: string;
  temperatura: string;
  glucemia: string;
  llenadoCapilar: number | null;
  glasgowOcular: number | null;
  glasgowVerbal: number | null;
  glasgowMotor: number | null;
};

export type AtencionForm = {
  /** Clave de idempotencia de la atención (AtencionPrehospitalariaRequest.RequestId). */
  requestId: string;
  despachadoPor: number | null;
  tipoAtencion: number | null;
  nombreEventoEspecial: string;
  causa: number | null;
  fueTrasladado: boolean | null;
  hospitalId: number | null;
  recibidoPor: string;
  motivoNoTraslado: number | null;
  antecedentes: string;
  hallazgosPositivos: string;
  diagnosticoPresuntivo: string;
  procedimientosRealizados: string;
  insumosUtilizados: string;
  medicoAgenteId: number | null;
  reguladorAgenteId: number | null;
  signosVitales: TomaSignosForm[];
};

/** Persona atendida: sus datos (para encontrarla o agregarla en el evento) y su atención. */
export type PacienteForm = {
  key: string;
  /** Id en el evento si ya estaba registrada (lo puso la vial); null = paciente nuevo. */
  ciudadanoId: number | null;
  rol: RolCiudadano;
  identificacion: string;
  nombre: string;
  apellido: string;
  sexo: Sexo;
  edad: string;
  telefono: string;
  atencion: AtencionForm;
};

// ------------------------------------------------------------------ Creación

export function nuevaToma(key: string, ahora: Date = new Date()): TomaSignosForm {
  return {
    key,
    tomadaUtc: ahora.toISOString(),
    frecuenciaCardiaca: '',
    frecuenciaRespiratoria: '',
    tensionSistolica: '',
    tensionDiastolica: '',
    saturacionOxigeno: '',
    temperatura: '',
    glucemia: '',
    llenadoCapilar: null,
    glasgowOcular: null,
    glasgowVerbal: null,
    glasgowMotor: null,
  };
}

export function nuevaAtencion(requestId: string): AtencionForm {
  return {
    requestId,
    despachadoPor: null,
    tipoAtencion: TipoAtencionValue.AsistenciaMedica,
    nombreEventoEspecial: '',
    causa: null,
    fueTrasladado: null,
    hospitalId: null,
    recibidoPor: '',
    motivoNoTraslado: null,
    antecedentes: '',
    hallazgosPositivos: '',
    diagnosticoPresuntivo: '',
    procedimientosRealizados: '',
    insumosUtilizados: '',
    medicoAgenteId: null,
    reguladorAgenteId: null,
    signosVitales: [],
  };
}

export function nuevoPaciente(key: string, requestId: string): PacienteForm {
  return {
    key,
    ciudadanoId: null,
    rol: RolCiudadanoValue.Paciente,
    identificacion: '',
    nombre: '',
    apellido: '',
    sexo: SexoValue.NoIndicado,
    edad: '',
    telefono: '',
    atencion: nuevaAtencion(requestId),
  };
}

const textoDe = (n: number | null | undefined) => (n == null ? '' : String(n));

/** Una atención ya registrada en el servidor (p. ej. la ambulancia vuelve a abrir el evento). */
export function atencionDesdeDetalle(a: AtencionDetalle, requestId: string, keyToma: (i: number) => string): AtencionForm {
  return {
    requestId,
    despachadoPor: a.despachadoPor,
    tipoAtencion: a.tipoAtencion,
    nombreEventoEspecial: a.nombreEventoEspecial ?? '',
    causa: a.causa,
    fueTrasladado: a.fueTrasladado,
    hospitalId: a.hospitalId,
    recibidoPor: a.recibidoPor ?? '',
    motivoNoTraslado: a.motivoNoTraslado,
    antecedentes: a.antecedentes ?? '',
    hallazgosPositivos: a.hallazgosPositivos ?? '',
    diagnosticoPresuntivo: a.diagnosticoPresuntivo ?? '',
    procedimientosRealizados: a.procedimientosRealizados ?? '',
    insumosUtilizados: a.insumosUtilizados ?? '',
    medicoAgenteId: a.medicoAgenteId,
    reguladorAgenteId: a.reguladorAgenteId,
    signosVitales: a.signosVitales.map((s, i) => ({
      key: keyToma(i),
      tomadaUtc: s.tomadaUtc,
      frecuenciaCardiaca: textoDe(s.frecuenciaCardiaca),
      frecuenciaRespiratoria: textoDe(s.frecuenciaRespiratoria),
      tensionSistolica: textoDe(s.tensionSistolica),
      tensionDiastolica: textoDe(s.tensionDiastolica),
      saturacionOxigeno: textoDe(s.saturacionOxigeno),
      temperatura: textoDe(s.temperatura),
      glucemia: textoDe(s.glucemia),
      llenadoCapilar: s.llenadoCapilar,
      glasgowOcular: s.glasgowOcular,
      glasgowVerbal: s.glasgowVerbal,
      glasgowMotor: s.glasgowMotor,
    })),
  };
}

// ------------------------------------------------------------------ Cálculos

/** Glasgow total (3-15) o null si falta alguno de los tres componentes. */
export function glasgowTotal(t: Pick<TomaSignosForm, 'glasgowOcular' | 'glasgowVerbal' | 'glasgowMotor'>): number | null {
  return t.glasgowOcular && t.glasgowVerbal && t.glasgowMotor ? t.glasgowOcular + t.glasgowVerbal + t.glasgowMotor : null;
}

/** Gravedad orientativa del Glasgow: 13-15 leve, 9-12 moderado, 3-8 grave. */
export function gravedadGlasgow(total: number): 'leve' | 'moderado' | 'grave' {
  return total >= 13 ? 'leve' : total >= 9 ? 'moderado' : 'grave';
}

/** Solo dígitos (enteros), hasta `max` caracteres. */
export const formatEntero = (raw: string, max = 4) => raw.replace(/\D/g, '').slice(0, max);

/** Decimal con coma o punto, una cifra decimal (temperatura). */
export function formatDecimal(raw: string): string {
  const limpio = raw.replace(',', '.').replace(/[^\d.]/g, '');
  const [entero, ...resto] = limpio.split('.');
  return resto.length ? `${entero.slice(0, 2)}.${resto.join('').slice(0, 1)}` : entero.slice(0, 2);
}

const numero = (valor: string): number | null => {
  const t = valor.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

export const nombrePaciente = (p: Pick<PacienteForm, 'nombre' | 'apellido' | 'identificacion'>) =>
  `${p.nombre} ${p.apellido}`.trim() || p.identificacion || 'Paciente sin identificar';

// ------------------------------------------------------------------ Validación

function rango(errores: FormErrors, campo: string, valor: string, min: number, max: number, etiqueta: string) {
  const n = numero(valor);
  if (valor.trim() && n === null) errores[campo] = `${etiqueta}: valor no válido.`;
  else if (n !== null && (n < min || n > max)) errores[campo] = `${etiqueta} debe estar entre ${min} y ${max}.`;
}

/** Errores de una toma, con claves sin prefijo (fc, tas...). */
export function validarToma(t: TomaSignosForm, ahora: Date = new Date()): FormErrors {
  const e: FormErrors = {};
  if (Date.parse(t.tomadaUtc) > ahora.getTime() + 5 * 60_000) e.tomadaUtc = 'La hora de la toma no puede estar en el futuro.';
  rango(e, 'frecuenciaCardiaca', t.frecuenciaCardiaca, 0, LIMITES.frecuenciaCardiaca, 'La frecuencia cardiaca');
  rango(e, 'frecuenciaRespiratoria', t.frecuenciaRespiratoria, 0, LIMITES.frecuenciaRespiratoria, 'La frecuencia respiratoria');
  rango(e, 'tensionSistolica', t.tensionSistolica, 0, LIMITES.tensionSistolica, 'La tensión sistólica');
  rango(e, 'tensionDiastolica', t.tensionDiastolica, 0, LIMITES.tensionDiastolica, 'La tensión diastólica');
  rango(e, 'saturacionOxigeno', t.saturacionOxigeno, 0, 100, 'La saturación');
  rango(e, 'temperatura', t.temperatura, LIMITES.temperaturaMin, LIMITES.temperaturaMax, 'La temperatura');
  rango(e, 'glucemia', t.glucemia, 0, LIMITES.glucemia, 'La glucemia');

  const tas = numero(t.tensionSistolica);
  const tad = numero(t.tensionDiastolica);
  if (!e.tensionSistolica && !e.tensionDiastolica && tas && tad !== null && tas <= tad)
    e.tensionSistolica = 'La sistólica debe ser mayor que la diastólica.';

  const glasgow = [t.glasgowOcular, t.glasgowVerbal, t.glasgowMotor].filter((g) => g != null).length;
  if (glasgow !== 0 && glasgow !== 3) e.glasgow = 'Indique los tres componentes de Glasgow (ocular, verbal y motor) o ninguno.';

  const vacia =
    !t.frecuenciaCardiaca && !t.frecuenciaRespiratoria && !t.tensionSistolica && !t.tensionDiastolica &&
    !t.saturacionOxigeno && !t.temperatura && !t.glucemia && t.llenadoCapilar == null && glasgow === 0;
  if (vacia) e.toma = 'La toma está vacía: registre al menos un signo vital o quítela.';
  return e;
}

/** Errores de la atención; las de una toma van como `signos.{i}.{campo}`. */
export function validarAtencion(a: AtencionForm, ahora: Date = new Date()): FormErrors {
  const e: FormErrors = {};
  if (a.despachadoPor == null) e.despachadoPor = 'Indique quién despachó la ambulancia.';
  if (a.tipoAtencion == null) e.tipoAtencion = 'Indique el tipo de atención.';
  if (a.causa == null) e.causa = 'Indique si la causa es traumática o clínica.';
  if (a.tipoAtencion === TipoAtencionValue.EventoEspecial && !a.nombreEventoEspecial.trim())
    e.nombreEventoEspecial = 'Indique el nombre del evento especial.';

  if (a.fueTrasladado == null) e.fueTrasladado = 'Indique si el paciente fue trasladado.';
  else if (a.fueTrasladado && a.hospitalId == null) e.hospitalId = 'Indique el centro de salud al que se trasladó.';
  else if (!a.fueTrasladado && a.motivoNoTraslado == null) e.motivoNoTraslado = 'Indique por qué no fue trasladado.';

  const cortos: (keyof AtencionForm)[] = ['nombreEventoEspecial', 'recibidoPor'];
  for (const c of cortos)
    if ((a[c] as string).trim().length > LIMITES.textoCorto) e[c] = `Máximo ${LIMITES.textoCorto} caracteres.`;
  const largos: (keyof AtencionForm)[] = [
    'antecedentes',
    'hallazgosPositivos',
    'diagnosticoPresuntivo',
    'procedimientosRealizados',
    'insumosUtilizados',
  ];
  for (const c of largos)
    if ((a[c] as string).trim().length > LIMITES.textoLargo) e[c] = `Máximo ${LIMITES.textoLargo} caracteres.`;

  if (a.signosVitales.length > LIMITES.maxTomas) e.signosVitales = `No más de ${LIMITES.maxTomas} tomas de signos vitales.`;
  a.signosVitales.forEach((t, i) => {
    for (const [campo, mensaje] of Object.entries(validarToma(t, ahora))) e[`signos.${i}.${campo}`] = mensaje;
  });
  return e;
}

export function validarPaciente(p: PacienteForm, ahora: Date = new Date()): FormErrors {
  const e: FormErrors = {};
  const edad = edadONull(p.edad);
  if (p.edad.trim() && (edad === null || edad > EDAD_MAXIMA)) e.edad = `La edad debe estar entre 0 y ${EDAD_MAXIMA} años.`;
  for (const [campo, mensaje] of Object.entries(validarAtencion(p.atencion, ahora))) e[`atencion.${campo}`] = mensaje;
  return e;
}

// ------------------------------------------------------------------ Envío

const textoONull = (v: string) => (v.trim() ? v.trim() : null);

export function toSignosRequest(t: TomaSignosForm): SignosVitalesRequest {
  return {
    tomadaUtc: t.tomadaUtc,
    frecuenciaCardiaca: numero(t.frecuenciaCardiaca),
    frecuenciaRespiratoria: numero(t.frecuenciaRespiratoria),
    tensionSistolica: numero(t.tensionSistolica),
    tensionDiastolica: numero(t.tensionDiastolica),
    saturacionOxigeno: numero(t.saturacionOxigeno),
    temperatura: numero(t.temperatura),
    glucemia: numero(t.glucemia),
    llenadoCapilar: t.llenadoCapilar,
    glasgowOcular: t.glasgowOcular,
    glasgowVerbal: t.glasgowVerbal,
    glasgowMotor: t.glasgowMotor,
  };
}

export function toAtencionRequest(a: AtencionForm): AtencionPrehospitalariaRequest {
  if (a.despachadoPor == null || a.tipoAtencion == null || a.causa == null || a.fueTrasladado == null)
    throw new Error('Atención incompleta: valide antes de enviar.');
  return {
    despachadoPor: a.despachadoPor,
    tipoAtencion: a.tipoAtencion,
    causa: a.causa,
    fueTrasladado: a.fueTrasladado,
    hospitalId: a.fueTrasladado ? a.hospitalId : null,
    recibidoPor: a.fueTrasladado ? textoONull(a.recibidoPor) : null,
    motivoNoTraslado: a.fueTrasladado ? null : a.motivoNoTraslado,
    nombreEventoEspecial: a.tipoAtencion === TipoAtencionValue.EventoEspecial ? textoONull(a.nombreEventoEspecial) : null,
    antecedentes: textoONull(a.antecedentes),
    hallazgosPositivos: textoONull(a.hallazgosPositivos),
    diagnosticoPresuntivo: textoONull(a.diagnosticoPresuntivo),
    procedimientosRealizados: textoONull(a.procedimientosRealizados),
    insumosUtilizados: textoONull(a.insumosUtilizados),
    medicoAgenteId: a.medicoAgenteId,
    reguladorAgenteId: a.reguladorAgenteId,
    signosVitales: [...a.signosVitales].sort((x, y) => x.tomadaUtc.localeCompare(y.tomadaUtc)).map(toSignosRequest),
    requestId: a.requestId,
  };
}

export function toPacienteRequest(p: PacienteForm): AtencionPacienteRequest {
  const identificacion = p.identificacion.replace(/[^0-9A-Za-z]/g, '');
  return {
    atencion: toAtencionRequest(p.atencion),
    identificacion: identificacion || null,
    nombre: textoONull(p.nombre),
    apellido: textoONull(p.apellido),
    sexo: p.sexo,
    telefono: textoONull(p.telefono),
    nacionalidadId: null,
    edad: edadONull(p.edad),
    // La persona que ya está en el evento (la registró la vial o es un herido sin identificar del reporte
    // rápido): la central le pone la atención a ella en lugar de crear otra
    ciudadanoId: p.ciudadanoId,
  };
}

export { formatIdentificacion };
