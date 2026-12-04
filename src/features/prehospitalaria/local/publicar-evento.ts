import * as Crypto from 'expo-crypto';

import { registrarEvento } from '@/features/events/api';
import { toRegistrarEventoRequest } from '@/features/events/form/evento-form';
import { asignarServerId, obtenerEventoLocal, type LocalDb, type SesionEvento } from '@/features/events/local/eventos-local';
import { EstadoEventoValue } from '@/features/events/types';

/**
 * Para pedir una ambulancia el evento debe existir en el centro. Uno que el agente registró y aún no
 * envió (se envía al cerrarlo) se registra ahora en la API en curso, sin cierre ni fotos, y queda con
 * su número como si lo hubiera asignado el centro: al cerrarlo se completa con PUT.
 *
 * El requestId del registro se cambia después de recibir el número: el PUT final debe llevar uno
 * distinto o la API lo tomaría como un reenvío del registro y no aplicaría el cierre. Si la respuesta
 * se pierde, el reintento lleva aún el mismo y la API devuelve el mismo evento (no lo duplica).
 */
export async function publicarEventoEnCurso(db: LocalDb, token: string, sesion: SesionEvento, localId: number): Promise<number> {
  const evento = await obtenerEventoLocal(db, localId, sesion);
  if (!evento) throw new Error('El evento no existe en este dispositivo.');
  if (evento.serverId != null) return evento.serverId;
  if (evento.estado !== EstadoEventoValue.EnCurso)
    throw new Error('El evento ya está cerrado: no se puede pedir una ambulancia.');

  const { id } = await registrarEvento(token, toRegistrarEventoRequest(evento.form));
  await asignarServerId(db, localId, id);
  await db.runAsync('UPDATE eventos SET request_id = ? WHERE id = ? AND synced = 0', Crypto.randomUUID(), localId);
  return id;
}
