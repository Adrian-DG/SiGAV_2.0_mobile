/**
 * Lectura local del JWT, sin verificar la firma (eso lo hace la API). Sirve para saber si el
 * token ya venció y quién es el agente sin necesidad de conexión.
 */

/** Claims del token móvil (Application/Contracts/Authentication/SesionClaims.cs, JwtBearerHelper.GenerateMovilToken). */
type JwtPayload = {
  exp?: number; // segundos desde epoch (UTC)
  sub?: string; // AgenteId
  sesion?: string; // "movil" | "web"
  name?: string; // cédula del agente
  nombre?: string; // "Apellido Nombre"
  rango?: string;
  institucion?: string; // siglas (ARD, ERD, PN...)
  unidadId?: string;
  ficha?: string;
  // Componente: segundo agente de la unidad (opcional)
  componenteId?: string;
  componenteCedula?: string;
  componenteNombre?: string;
  componenteRango?: string;
  componenteInstitucion?: string;
  /** AreaOperativaEnum del agente (6 = PreHospitalaria) y del componente. */
  area?: string;
  componenteArea?: string;
  /** El agente puede usar todos los formularios (p. ej. supervisión). */
  accesoTotal?: string | boolean;
  /** Minutos entre envíos automáticos de los eventos (AppMovil:EnvioAutomaticoEventosMinutos en la API). */
  envioEventosMin?: string | number;
};

function decodeBase64Url(segment: string): string {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return decodeURIComponent(
    Array.from(atob(padded), (char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
  );
}

function readPayload(token: string): JwtPayload | null {
  try {
    const [, payload] = token.split('.');
    return payload ? (JSON.parse(decodeBase64Url(payload)) as JwtPayload) : null;
  } catch {
    return null;
  }
}

/**
 * true si el token venció o no se puede leer. Se aplica un margen para no usar un token que
 * vencería durante la petición.
 */
/** Momento (ms desde epoch) en que vence el token, o null si no lo indica. */
export function vencimientoToken(token: string): number | null {
  const exp = readPayload(token)?.exp;
  return exp ? exp * 1000 : null;
}

export function isTokenExpired(token: string, marginSeconds = 30): boolean {
  const exp = readPayload(token)?.exp;
  if (!exp) return true;
  return Date.now() / 1000 >= exp - marginSeconds;
}

/** Agente y unidad de la sesión, tal como vienen en el token móvil. */
export type SesionMovil = {
  agenteId: number;
  /** Cédula, sin guiones. */
  identificacion: string;
  /** "Apellido Nombre". */
  nombre: string;
  rango: string;
  /** Siglas de la institución (ARD, ERD, PN...). */
  institucion: string;
  unidadId: number;
  ficha: string;
  /**
   * Segundo agente que opera la unidad, o null si el agente va solo. Cada evento indica cuál de
   * los dos lo atiende (uno puede quedarse en un evento mientras el otro va a otro).
   */
  componente: AgenteUnidad | null;
  /** AreaOperativaEnum del agente de la sesión (0 si el token no lo trae: tokens anteriores). */
  areaOperativa: number;
  accesoTotal: boolean;
  /**
   * Minutos entre envíos automáticos de los eventos cerrados que siguen en el teléfono, según la API; null si
   * el token no lo trae (tokens anteriores): la app usa su valor por defecto.
   */
  envioAutomaticoEventosMinutos: number | null;
};

/** Un agente de la unidad: el de la sesión o su componente. */
export type AgenteUnidad = {
  agenteId: number;
  identificacion: string;
  nombre: string;
  rango: string;
  institucion: string;
  /** AreaOperativaEnum (0 = desconocida). */
  areaOperativa?: number;
};

const entero = (valor: string | undefined) => {
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Sesión del token móvil, o null si el token no es de la app (p. ej. uno web) o le faltan el
 * agente o la unidad: sin ellos la app no puede registrar ni filtrar eventos.
 */
export function leerSesionMovil(token: string): SesionMovil | null {
  const p = readPayload(token);
  if (!p || p.sesion !== 'movil') return null;

  const agenteId = entero(p.sub);
  const unidadId = entero(p.unidadId);
  if (!agenteId || !unidadId || !p.ficha) return null;

  const componenteId = entero(p.componenteId);
  const componente: AgenteUnidad | null = componenteId
    ? {
        agenteId: componenteId,
        identificacion: p.componenteCedula ?? '',
        nombre: p.componenteNombre?.trim() ?? '',
        rango: p.componenteRango?.trim() ?? '',
        institucion: p.componenteInstitucion?.trim() ?? '',
        areaOperativa: entero(p.componenteArea) ?? 0,
      }
    : null;

  return {
    agenteId,
    identificacion: p.name ?? '',
    nombre: p.nombre?.trim() ?? '',
    rango: p.rango?.trim() ?? '',
    institucion: p.institucion?.trim() ?? '',
    unidadId,
    ficha: p.ficha,
    componente,
    areaOperativa: entero(p.area) ?? 0,
    accesoTotal: p.accesoTotal === true || p.accesoTotal === 'true',
    envioAutomaticoEventosMinutos: entero(p.envioEventosMin == null ? undefined : String(p.envioEventosMin)),
  };
}

/** Agentes que operan la unidad de la sesión: el de la sesión primero y, si hay, su componente. */
export function agentesDeLaUnidad(sesion: SesionMovil): AgenteUnidad[] {
  const { agenteId, identificacion, nombre, rango, institucion, componente } = sesion;
  return componente ? [{ agenteId, identificacion, nombre, rango, institucion }, componente] : [{ agenteId, identificacion, nombre, rango, institucion }];
}

/** "Rango · Nombre · Institución" para mostrar un agente. */
export function describirAgente(agente: Pick<AgenteUnidad, 'rango' | 'nombre' | 'institucion'>): string {
  return [agente.rango, agente.nombre, agente.institucion].filter(Boolean).join(' · ');
}

/** AreaOperativaEnum.PreHospitalaria (Domain/Enums). */
export const AREA_PREHOSPITALARIA = 6;

/**
 * La unidad trabaja la atención prehospitalaria (ambulancia): su agente o su componente son del área
 * PreHospitalaria, o el agente tiene acceso total. Con eso la app muestra el formulario clínico.
 */
export function esPrehospitalaria(sesion: SesionMovil): boolean {
  return (
    sesion.accesoTotal ||
    sesion.areaOperativa === AREA_PREHOSPITALARIA ||
    sesion.componente?.areaOperativa === AREA_PREHOSPITALARIA
  );
}
