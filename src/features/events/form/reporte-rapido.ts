/**
 * Reporte rápido de accidente (sin React, para poder probarlo aislado).
 *
 * En un accidente con heridos el agente muchas veces no puede tomar cédulas ni placas al llegar:
 * primero hay que avisar a la central y pedir la ambulancia. El reporte rápido pide solo lo
 * esencial (ubicación, qué pasó, cuántas personas, una descripción y el apoyo) y crea el evento
 * "en curso". Cada herido indicado entra como paciente sin identificar (la central y la ambulancia los ven
 * desde el primer momento, y el evento queda con prioridad crítica); vehículos y datos de cada persona se
 * completan después, editando el evento desde «En curso».
 */
import { RolCiudadanoValue } from '../types';
import { MAX_PERSONAS, nuevoEventoForm, nuevoInvolucrado, type EventoForm, type InvolucradoForm, type Ubicacion } from './evento-form';

/** Heridos que puede indicar el agente: cada uno es una persona del evento (Evento.MaxCiudadanos). */
export const MAX_PERSONAS_REPORTE = MAX_PERSONAS;

export type ReporteRapido = {
  ubicacion: Ubicacion | null;
  provinciaId: number | null;
  municipioId: number | null;
  /** Tipos de accidente (Choque, Volcadura…): la API exige al menos uno. */
  tipoEventoIds: number[];
  /** Personas heridas: se agregan como pacientes sin identificar (y dimensionan la ambulancia). */
  personas: number;
  /** Tipo de vehículo, color, situación… */
  comentario: string;
  pedirAmbulancia: boolean;
  pedirGrua: boolean;
};

export type ErroresReporte = Partial<Record<'ubicacion' | 'municipio' | 'tipos' | 'personas', string>>;

export function nuevoReporteRapido(): ReporteRapido {
  return {
    ubicacion: null,
    provinciaId: null,
    municipioId: null,
    tipoEventoIds: [],
    personas: 0,
    comentario: '',
    pedirAmbulancia: false,
    pedirGrua: false,
  };
}

/** Lo mínimo para crear el evento en la central. */
export function validarReporte(r: ReporteRapido): ErroresReporte {
  const errores: ErroresReporte = {};
  if (!r.ubicacion) errores.ubicacion = 'Espere la ubicación del GPS.';
  if (!r.municipioId) errores.municipio = 'Seleccione el municipio.';
  if (r.tipoEventoIds.length === 0) errores.tipos = 'Indique qué pasó.';
  if (r.pedirAmbulancia && r.personas < 1) errores.personas = 'Para pedir la ambulancia indique cuántas personas están heridas.';
  return errores;
}

/** Ajusta la cantidad con los botones − / +, sin salirse del rango. */
export const ajustarPersonas = (actual: number, delta: number) => Math.min(MAX_PERSONAS_REPORTE, Math.max(0, actual + delta));

/**
 * Comentario del evento: la cantidad de heridos va también al inicio del comentario, para que la central la
 * lea junto con la descripción (las personas aún no tienen datos).
 */
export function comentarioDelReporte(r: Pick<ReporteRapido, 'personas' | 'comentario'>): string {
  const personas =
    r.personas > 0 ? `Personas heridas: ${r.personas}.` : 'Personas heridas: sin determinar.';
  const descripcion = r.comentario.trim();
  return descripcion ? `${personas} ${descripcion}` : personas;
}

/**
 * El evento que se guarda en el dispositivo y se publica en la central: sin vehículos, con un paciente sin
 * identificar por cada herido (con los tipos del accidente, porque aún no tiene vehículo).
 */
export function reporteAEventoForm(r: ReporteRapido, requestId: string, ahora: Date = new Date()): EventoForm {
  return {
    ...nuevoEventoForm(requestId, ahora),
    ubicacion: r.ubicacion,
    provinciaId: r.provinciaId,
    municipioId: r.municipioId,
    tipoEventoIds: [...r.tipoEventoIds],
    comentario: comentarioDelReporte(r),
    involucrados: heridosSinIdentificar(r.personas, r.tipoEventoIds, requestId),
  };
}

/**
 * Lo que se agrega al comentario al tocar un atajo: un vehículo ("Motocicleta") va separado por
 * coma; un color sigue al vehículo con un espacio ("Motocicleta, carro gris").
 */
export function agregarAlComentario(comentario: string, texto: string, separador: ', ' | ' ' = ', '): string {
  const actual = comentario.trim();
  if (!actual) return texto.charAt(0).toUpperCase() + texto.slice(1);
  if (/[,.;:]$/.test(actual)) return `${actual} ${texto}`;
  return `${actual}${separador}${texto}`;
}

/** Hay algo que se perdería al salir sin enviar. */
export const reporteTieneDatos = (r: ReporteRapido, inicial: ReporteRapido) =>
  r.personas !== inicial.personas ||
  r.comentario.trim() !== '' ||
  r.pedirAmbulancia !== inicial.pedirAmbulancia ||
  r.pedirGrua !== inicial.pedirGrua ||
  r.tipoEventoIds.join() !== inicial.tipoEventoIds.join();

/** N pacientes sin datos: el agente los identifica después, o la ambulancia al atenderlos. */
export function heridosSinIdentificar(cantidad: number, tipoEventoIds: number[], prefijo: string): InvolucradoForm[] {
  return Array.from({ length: Math.min(cantidad, MAX_PERSONAS) }, (_, i) => ({
    ...nuevoInvolucrado(`${prefijo}-herido-${i + 1}`, RolCiudadanoValue.Paciente),
    tipoEventoIds: [...tipoEventoIds],
  }));
}

/** Persona sin ningún dato que la identifique (como los heridos del reporte rápido). */
export const esSinIdentificar = (inv: Pick<InvolucradoForm, 'identificacion' | 'nombre' | 'apellido'>) =>
  !inv.identificacion.trim() && !inv.nombre.trim() && !inv.apellido.trim();
