import type { Sexo, TipoApoyo } from '@/features/events/types';

// Enums de Backend/Domain/Enums/PrehospitalariaEnums.cs (empiezan en 1).

export const DESPACHO: Record<number, string> = { 1: 'Sistema 911', 2: 'MOPC' };

export const TipoAtencionValue = { AsistenciaMedica: 1, Movimiento: 2, EventoEspecial: 3 } as const;
export const TIPO_ATENCION: Record<number, string> = { 1: 'Asistencia médica', 2: 'Movimiento', 3: 'Evento especial' };

export const CAUSA_ATENCION: Record<number, string> = { 1: 'Traumática', 2: 'Clínica' };

export const MOTIVO_NO_TRASLADO: Record<number, string> = {
  1: 'No amerita traslado',
  2: 'Trasladado por el 911',
  3: 'Rechazó la asistencia',
  4: 'Rechazó el traslado',
  5: 'Apoyo a otra unidad alfa',
  6: 'Apoyo al 911',
};

export const LLENADO_CAPILAR: Record<number, string> = { 1: 'Normal (< 2 s)', 2: 'Retrasado (> 2 s)' };

/** Escala de Glasgow: puntaje y descripción de cada respuesta. */
export const GLASGOW_OCULAR: Record<number, string> = { 4: 'Espontánea', 3: 'A la voz', 2: 'Al dolor', 1: 'Ninguna' };
export const GLASGOW_VERBAL: Record<number, string> = {
  5: 'Orientado',
  4: 'Confuso',
  3: 'Palabras inapropiadas',
  2: 'Sonidos incomprensibles',
  1: 'Ninguna',
};
export const GLASGOW_MOTOR: Record<number, string> = {
  6: 'Obedece órdenes',
  5: 'Localiza el dolor',
  4: 'Retira al dolor',
  3: 'Flexión anormal',
  2: 'Extensión',
  1: 'Ninguna',
};

/** Opciones de un selector a partir de uno de los mapas de arriba. */
export const opcionesDe = (mapa: Record<number, string>) =>
  Object.entries(mapa).map(([id, nombre]) => ({ id: Number(id), nombre }));

// ------------------------------------------------------------------ Límites (Domain/Entities/Operaciones)

export const LIMITES = {
  textoCorto: 150,
  textoLargo: 2000,
  maxTomas: 20,
  frecuenciaCardiaca: 300,
  frecuenciaRespiratoria: 80,
  tensionSistolica: 300,
  tensionDiastolica: 200,
  temperaturaMin: 25,
  temperaturaMax: 45,
  glucemia: 1000,
  comentarioSolicitud: 500,
  maxPacientesSolicitud: 99,
} as const;

// ------------------------------------------------------------------ Contratos de la API

/** Mirrors AtencionPrehospitalaria.cs SignosVitalesRequest. */
export type SignosVitalesRequest = {
  tomadaUtc: string;
  frecuenciaCardiaca: number | null;
  frecuenciaRespiratoria: number | null;
  tensionSistolica: number | null;
  tensionDiastolica: number | null;
  saturacionOxigeno: number | null;
  temperatura: number | null;
  glucemia: number | null;
  llenadoCapilar: number | null;
  glasgowOcular: number | null;
  glasgowVerbal: number | null;
  glasgowMotor: number | null;
};

/** Mirrors AtencionPrehospitalariaRequest. */
export type AtencionPrehospitalariaRequest = {
  despachadoPor: number;
  tipoAtencion: number;
  causa: number;
  fueTrasladado: boolean;
  hospitalId: number | null;
  recibidoPor: string | null;
  motivoNoTraslado: number | null;
  nombreEventoEspecial: string | null;
  antecedentes: string | null;
  hallazgosPositivos: string | null;
  diagnosticoPresuntivo: string | null;
  procedimientosRealizados: string | null;
  insumosUtilizados: string | null;
  medicoAgenteId: number | null;
  reguladorAgenteId: number | null;
  signosVitales: SignosVitalesRequest[];
  requestId: string;
};

/** Mirrors RegistrarAtenciones.cs AtencionPacienteRequest. */
export type AtencionPacienteRequest = {
  atencion: AtencionPrehospitalariaRequest;
  identificacion: string | null;
  nombre: string | null;
  apellido: string | null;
  sexo: Sexo;
  telefono: string | null;
  nacionalidadId: number | null;
  edad: number | null;
  /** Persona del evento a la que se registra la atención (p. ej. un herido sin identificar del reporte rápido). */
  ciudadanoId?: number | null;
};

export type RegistrarAtencionesResult = { eventoId: number; ciudadanoIds: number[] };

/** Mirrors SolicitudesApoyo.cs SolicitudApoyoViewModel (ambulancia o grúa). */
export type SolicitudApoyo = {
  id: number;
  tipo: TipoApoyo;
  solicitadaUtc: string;
  unidadId: number;
  ficha: string;
  agenteId: number;
  agente: string;
  cantidadPacientes: number | null;
  comentario: string | null;
  atendidaUtc: string | null;
};

/** Mirrors AgenteAutoCompleteViewModel (médico y regulador). */
export type PersonalPrehospitalario = { id: number; identificacion: string; nombre: string; areaOperativa: number };

/** Atención en el detalle del evento (AtencionPrehospitalariaViewModel), lo que usa la app para continuarla. */
export type AtencionDetalle = Omit<AtencionPrehospitalariaRequest, 'signosVitales' | 'requestId'> & {
  signosVitales: SignosVitalesRequest[];
};
