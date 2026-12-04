/**
 * Mirrors Domain/Enums/EstadoEventoEnum.cs and CategoriaEventoEnum.cs. The API has no
 * JsonStringEnumConverter configured, so these travel over the wire as their raw int values.
 */
export const EstadoEventoValue = {
  Pendiente: 1,
  EnCurso: 2,
  Completado: 3,
  /** La unidad da seguridad mientras llega el apoyo (grúa o ambulancia). */
  EnEsperaApoyo: 4,
} as const;
export type EstadoEvento = (typeof EstadoEventoValue)[keyof typeof EstadoEventoValue];

/** Domain/Enums/TipoApoyoEnum.cs: apoyo que pide la unidad en campo (la ambulancia la designa Prehospitalaria; la grúa, el call center). */
export const TipoApoyoValue = {
  Ambulancia: 1,
  Grua: 2,
} as const;
export type TipoApoyo = (typeof TipoApoyoValue)[keyof typeof TipoApoyoValue];

/** Domain/Enums/PrioridadEventoEnum.cs: la calcula el servidor (heridos o ambulancia = crítica; accidente = alta) y la central puede cambiarla. */
export const PrioridadValue = {
  Normal: 1,
  Alta: 2,
  Critica: 3,
} as const;
export type Prioridad = (typeof PrioridadValue)[keyof typeof PrioridadValue];

export const PRIORIDAD_LABELS: Record<Prioridad, string> = {
  [PrioridadValue.Normal]: 'Normal',
  [PrioridadValue.Alta]: 'Alta',
  [PrioridadValue.Critica]: 'Crítica',
};

export const TIPO_APOYO_LABELS: Record<TipoApoyo, string> = {
  [TipoApoyoValue.Ambulancia]: 'ambulancia',
  [TipoApoyoValue.Grua]: 'grúa',
};

export const CategoriaEventoValue = {
  Asistencia: 1,
  Accidente: 2,
} as const;
export type CategoriaEvento = (typeof CategoriaEventoValue)[keyof typeof CategoriaEventoValue];

/**
 * Item de listado de eventos (Asistencia en SiGAV 1.0), servido por GET /api/eventos
 * (features/events/api.ts). Forma según EventoListItemViewModel (Application/Features/Operaciones/Eventos).
 */
export type EventoListItem = {
  id: number;
  estado: EstadoEvento;
  tipos: string[];
  /** Solo en la respuesta de la API (el listado local no la trae). */
  categorias?: CategoriaEvento[];
  ciudadanoPrincipal: string | null;
  vehiculoDescripcion: string | null;
  direccion: string | null;
  fechaHoraReporte: string;
  unidadFicha: string;
  unidadDenominacion?: string;
};

/** Mirrors Application/Common/Models/PagedResult.cs. */
export type PagedResult<T> = {
  items: T[];
  page: number;
  size: number;
  totalCount: number;
  totalPages: number;
};

/** Mirrors Domain/Enums/RolCiudadanoEnum.cs. */
export const RolCiudadanoValue = {
  Conductor: 1,
  Pasajero: 2,
  Peaton: 3,
  Paciente: 4,
  Otro: 5,
} as const;
export type RolCiudadano = (typeof RolCiudadanoValue)[keyof typeof RolCiudadanoValue];

/** Mirrors Domain/Enums/SexoEnum.cs. */
export const SexoValue = {
  NoIndicado: 0,
  Masculino: 1,
  Femenino: 2,
} as const;
export type Sexo = (typeof SexoValue)[keyof typeof SexoValue];

/**
 * Mirrors VehiculoEventoRequest (Application/Features/Operaciones/Eventos/RegistrarEvento.cs).
 * `clave` identifica el vehículo dentro del request: las personas la usan en `vehiculoClave`.
 */
export type VehiculoEventoRequest = {
  clave: string;
  placa: string | null;
  /** El agente confirmó que la placa no sigue los formatos del catálogo (extranjera, temporal...). */
  placaNoEstandar: boolean;
  tipoVehiculoId: number | null;
  marcaId: number | null;
  modeloId: number | null;
  colorId: number | null;
  marcaTexto: string | null;
  modeloTexto: string | null;
  colorTexto: string | null;
  /** Tipos atendidos a este vehículo, de entre los `tipoEventoIds` del evento. */
  tipoEventoIds: number[];
};

/** Mirrors CiudadanoEventoRequest. */
export type CiudadanoEventoRequest = {
  rol: RolCiudadano;
  identificacion: string | null;
  nombre: string | null;
  apellido: string | null;
  sexo: Sexo;
  /** Años al momento del evento. */
  edad: number | null;
  telefono: string | null;
  nacionalidadId: number | null;
  /** Clave del vehículo en que iba (null = sin vehículo). */
  vehiculoClave: string | null;
  /** Tipos atendidos a esta persona, de entre los `tipoEventoIds` del evento. */
  tipoEventoIds: number[];
};

/**
 * Mirrors RegistrarEventoCommand. Desde la app, unidad y canal los toma la API de la sesión (el agente
 * también, salvo que se indique su componente), y el tramo es el de la denominación de la unidad.
 */
export type RegistrarEventoRequest = {
  requestId: string;
  latitud: number;
  longitud: number;
  municipioId: number;
  /** Todos los tipos del evento: incluyen los de cada vehículo y persona. */
  tipoEventoIds: number[];
  fechaHoraReporteUtc: string;
  fechaHoraLlegadaUtc: string;
  direccion: string | null;
  comentario: string | null;
  /** Agente que atiende el evento: el de la sesión o su componente. Sin indicar, el de la sesión. */
  agenteId?: number;
  vehiculos: VehiculoEventoRequest[];
  ciudadanos: CiudadanoEventoRequest[];
  /** El evento se envía ya cerrado en el dispositivo: la API aplica llegada y cierre al registrarlo. */
  fechaHoraCompletadoUtc?: string;
  /** Id del catálogo de tipos de cierre (features/catalogos). */
  tipoCierreId?: number;
};

export type RegistrarEventoResult = {
  id: number;
  esDuplicado: boolean;
  /** Ids de cada vehículo y persona en el orden del request (para asociarles evidencias). */
  vehiculoIds?: number[];
  ciudadanoIds?: number[];
};

/**
 * Mirrors Application/Features/Operaciones/Eventos/EventoViewModels.cs EventoDetalleViewModel (lo que
 * usa la app para traer al dispositivo un evento asignado). Marca, modelo, color y nacionalidad
 * llegan como nombres, no como Ids del catálogo.
 */
export type EventoDetalle = {
  id: number;
  /** El del último envío que aceptó la API (POST o PUT); null si lo creó el centro y nadie lo ha enviado. */
  requestId: string | null;
  estado: EstadoEvento;
  /** false: el centro lo anuló. */
  isActive: boolean;
  latitud: number;
  longitud: number;
  direccion: string | null;
  municipioId: number;
  comentario: string | null;
  fechaHoraReporte: string;
  fechaHoraLlegada: string | null;
  tipos: { id: number; nombre: string; categoria: CategoriaEvento }[];
  /** rol: 1 Principal, 2 Apoyo, 3 Apoyo solicitado. */
  unidades: { unidadId: number; rol: number; agenteId: number }[];
  vehiculos: {
    id: number;
    placa: string | null;
    marca: string | null;
    modelo: string | null;
    color: string | null;
    tipoEventoIds: number[];
  }[];
  ciudadanos: {
    id: number;
    rol: RolCiudadano;
    identificacion: string | null;
    nombre: string | null;
    apellido: string | null;
    sexo: Sexo;
    telefono: string | null;
    vehiculoId: number | null;
    tipoEventoIds: number[];
    edad: number | null;
  }[];
};

/** Mirrors Domain/Enums/TipoEvidenciaEnum.cs. */
export const TipoEvidenciaValue = {
  Foto: 1,
  FirmaCiudadano: 2,
  FirmaAgente: 3,
  FotoPlaca: 4,
  FotoCedula: 5,
} as const;
export type TipoEvidencia = (typeof TipoEvidenciaValue)[keyof typeof TipoEvidenciaValue];

/** Mirrors Application/Features/Estadisticas/EstadisticasViewModels.cs (subset used by the home screen). */
export type CategoriaTotal = {
  categoria: CategoriaEvento;
  total: number;
};

export type ResumenEventos = {
  totalEventos: number;
  porCategoria: CategoriaTotal[];
};

export type EstadisticasEventosResponse = {
  desde: string;
  hasta: string;
  resumen: ResumenEventos;
};

/** Mirrors Domain/Enums/JerarquiaEnum.cs. */
export const JerarquiaValue = {
  Regional: 1,
  Tramo: 2,
  Unidad: 3,
} as const;
export type Jerarquia = (typeof JerarquiaValue)[keyof typeof JerarquiaValue];

/**
 * Mirrors Application/Features/Operaciones/Unidades/GetDenominacionActual.cs DenominacionActualViewModel.
 * esEncargado: nivel Supervisor Regional o Encargado de Tramo (ve estadísticas más allá de su unidad).
 */
export type DenominacionActual = {
  id: number;
  nombre: string;
  tramoId: number;
  tramo: string;
  nivel: string;
  jerarquia: Jerarquia;
  esEncargado: boolean;
};

/** Mirrors Domain/ViewModels/NamedViewModel.cs. */
export type NamedViewModel = {
  id: number;
  nombre: string;
};
