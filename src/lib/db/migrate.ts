import type { SQLiteDatabase } from 'expo-sqlite';

const DATABASE_VERSION = 12;

/**
 * Runs once per install (guarded by PRAGMA user_version), passed as SQLiteProvider's onInit.
 *
 * Esquema de la cola offline de eventos: el agente registra el evento en el lugar y, si no hay
 * conexión, queda aquí hasta poder enviarse a POST /api/eventos. Las tablas reflejan el agregado
 * Evento del backend (Domain/Entities/Operaciones/Evento.cs, EventoCiudadanoInfo) y el contrato
 * RegistrarEventoRequest (features/events/types.ts) que se envía al sincronizar:
 *
 * - eventos: cabecera del agregado. Unidad, agente, tramo y canal NO se guardan aquí — la API los
 *   toma de la sesión del agente al sincronizar (ver comentario de RegistrarEventoCommand).
 * - evento_tipos: espejo de la tabla puente evento_tipo_evento (EventoTipoEventoConfiguration).
 * - evento_ciudadanos: espejo de evento_ciudadano, con los value objects DatosPersona y
 *   DatosVehiculo aplanados en columnas de la misma tabla (igual que hace EF Core con OwnsOne
 *   en EventoCiudadanoConfiguration).
 *
 * No se modela evento_evidencias: el formulario de campo todavía no captura fotos ni firmas.
 *
 * Desde la v4 los catálogos (cat_*) también viven aquí: se descargan de GET /api/catalogos/movil
 * (features/catalogos/local/catalogos-local.ts) y el formulario se llena sin conexión.
 *
 * Desde la v5 los vehículos son filas propias (evento_vehiculos, espejo de evento_vehiculo) y cada
 * persona apunta al vehículo en que iba: un vehículo puede tener varias personas, o ninguna.
 *
 * Desde la v6 cada vehículo y persona guarda sus propios tipos de evento (espejo de
 * evento_vehiculo_tipo_evento y evento_ciudadano_tipo_evento); evento_tipos sigue siendo la unión.
 *
 * Desde la v7 cada persona guarda su edad (DatosPersona.Edad).
 *
 * Desde la v10 hay catálogo de hospitales y una cola de atenciones prehospitalarias (ambulancias).
 *
 * Desde la v11 los cambios a un evento que la central ya tiene se le envían solos (cambios_pendientes).
 *
 * Desde la v12 un evento que la API rechazó (4xx definitivo) queda marcado y el envío automático lo salta.
 */
export async function migrateDbIfNeeded(db: SQLiteDatabase): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const currentVersion = row?.user_version ?? 0;
  if (currentVersion >= DATABASE_VERSION) return;

  await db.execAsync('PRAGMA journal_mode = WAL');

  if (currentVersion < 2) {
    // v2 reemplaza la tabla plana de demo de la v1 (solo tuvo datos de muestra, nunca datos
    // reales) por el esquema normalizado de la cola offline.
    await db.execAsync('DROP TABLE IF EXISTS eventos');
    await db.execAsync(`
      CREATE TABLE eventos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        -- Clave de idempotencia (Evento.RequestId): evita duplicados si un envío se reintenta.
        request_id TEXT NOT NULL UNIQUE,
        -- Id que asigna la API una vez sincronizado; NULL mientras está pendiente.
        server_id INTEGER,
        -- EstadoEventoEnum: 1 Pendiente, 2 En curso, 3 Completado.
        estado INTEGER NOT NULL,
        latitud REAL NOT NULL,
        longitud REAL NOT NULL,
        municipio_id INTEGER NOT NULL,
        direccion TEXT,
        comentario TEXT,
        fecha_hora_reporte_utc TEXT NOT NULL,
        fecha_hora_llegada_utc TEXT,
        fecha_hora_completado_utc TEXT,
        -- Tipo de cierre (cat_tipos_cierre desde la v4); solo si el evento se envía ya completado.
        tipo_cierre INTEGER,
        -- Cola de sincronización: 0 pendiente de enviar, 1 ya confirmado por la API.
        synced INTEGER NOT NULL DEFAULT 0,
        sync_error TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      -- Tipos de evento seleccionados (Evento.Tipos, many-to-many con tipos_evento).
      CREATE TABLE evento_tipos (
        evento_id INTEGER NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
        tipo_evento_id INTEGER NOT NULL,
        PRIMARY KEY (evento_id, tipo_evento_id)
      );

      -- Personas involucradas (EventoCiudadanoInfo), con su vehículo aplanado en la misma fila
      -- (RolCiudadanoEnum en rol, SexoEnum en sexo; placa/tipo/marca/modelo/color solo si
      -- conVehiculo). *_texto se usa cuando el dato no está en el catálogo (DatosVehiculo).
      CREATE TABLE evento_ciudadanos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        evento_id INTEGER NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
        rol INTEGER NOT NULL,
        identificacion TEXT,
        nombre TEXT,
        apellido TEXT,
        sexo INTEGER NOT NULL DEFAULT 0,
        telefono TEXT,
        nacionalidad_id INTEGER,
        placa TEXT,
        tipo_vehiculo_id INTEGER,
        marca_id INTEGER,
        marca_texto TEXT,
        modelo_id INTEGER,
        modelo_texto TEXT,
        color_id INTEGER,
        color_texto TEXT
      );

      CREATE INDEX idx_evento_ciudadanos_evento_id ON evento_ciudadanos(evento_id);
      CREATE INDEX idx_eventos_synced ON eventos(synced);
    `);
  }

  if (currentVersion < 3) {
    // v3: el dispositivo es la fuente del listado y de la edición hasta que el agente envía.
    //  - agente_id / unidad_id: de quién es el evento (el teléfono puede compartirse entre turnos)
    //    y con qué sesión debe enviarse (la API toma unidad y agente del token).
    //  - provincia_id: el formulario la necesita para volver a editar el municipio.
    //  - updated_at: última edición local.
    //  - evento_tipos.nombre/categoria: foto del catálogo para mostrar el listado sin conexión.
    await db.execAsync(`
      ALTER TABLE eventos ADD COLUMN agente_id INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE eventos ADD COLUMN unidad_id INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE eventos ADD COLUMN provincia_id INTEGER;
      ALTER TABLE eventos ADD COLUMN updated_at TEXT;
      ALTER TABLE evento_tipos ADD COLUMN nombre TEXT;
      ALTER TABLE evento_tipos ADD COLUMN categoria INTEGER;

      CREATE INDEX idx_eventos_sesion ON eventos(agente_id, unidad_id, synced, estado);
    `);
  }

  if (currentVersion < 4) {
    // v4: catálogos en el dispositivo, copia de los activos en la API. Se reemplazan completos en
    // cada descarga (no se editan aquí), por eso no llevan IsActive ni auditoría.
    //  - tipo_cierre pasa a ser un Id del catálogo cat_tipos_cierre (antes el enum
    //    TipoCierreEventoEnum; el catálogo conserva los mismos Ids 1 a 7).
    await db.execAsync(`
      ALTER TABLE eventos RENAME COLUMN tipo_cierre TO tipo_cierre_id;

      CREATE TABLE cat_provincias (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_municipios (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, provincia_id INTEGER NOT NULL);
      -- categoria: CategoriaEventoEnum (1 Asistencia, 2 Accidente).
      CREATE TABLE cat_tipos_evento (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, categoria INTEGER NOT NULL);
      CREATE TABLE cat_tipos_cierre (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_nacionalidades (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_colores (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_tipos_vehiculo (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_marcas (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
      CREATE TABLE cat_modelos (
        id INTEGER PRIMARY KEY,
        nombre TEXT NOT NULL,
        marca_id INTEGER NOT NULL,
        tipo_vehiculo_id INTEGER NOT NULL
      );

      CREATE INDEX idx_cat_municipios_provincia ON cat_municipios(provincia_id);
      CREATE INDEX idx_cat_modelos_marca ON cat_modelos(marca_id, tipo_vehiculo_id);

      -- Versión (hash que da la API) y fecha de la última descarga de los catálogos.
      CREATE TABLE catalogos_meta (clave TEXT PRIMARY KEY, valor TEXT NOT NULL);
    `);
  }

  if (currentVersion < 5) {
    // v5: N vehículos por evento con N personas cada uno.
    //  - evento_vehiculos.clave: identifica el vehículo en el formulario y en el envío (las
    //    personas lo referencian por clave en el request, antes de que la API asigne Ids).
    //  - evento_ciudadanos.vehiculo_id: vehículo del mismo evento (NULL = sin vehículo).
    //  - Los vehículos guardados dentro de cada persona pasan a ser filas propias; dos personas
    //    del mismo evento con la misma placa quedan en un solo vehículo.
    //  - cat_prefijos_placa / cat_prefijo_placa_tipos: catálogo de formatos de placa.
    await db.execAsync(`
      CREATE TABLE evento_vehiculos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        evento_id INTEGER NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
        clave TEXT NOT NULL,
        placa TEXT,
        -- 1 = extranjera, temporal o ilegible: no se valida el formato con los prefijos.
        placa_no_estandar INTEGER NOT NULL DEFAULT 0,
        tipo_vehiculo_id INTEGER,
        marca_id INTEGER,
        marca_texto TEXT,
        modelo_id INTEGER,
        modelo_texto TEXT,
        color_id INTEGER,
        color_texto TEXT
      );
      CREATE INDEX idx_evento_vehiculos_evento_id ON evento_vehiculos(evento_id);

      ALTER TABLE evento_ciudadanos ADD COLUMN vehiculo_id INTEGER REFERENCES evento_vehiculos(id);

      INSERT INTO evento_vehiculos (evento_id, clave, placa, tipo_vehiculo_id, marca_id, marca_texto, modelo_id, modelo_texto, color_id, color_texto)
      SELECT c.evento_id, 'migrado-' || c.id, c.placa, c.tipo_vehiculo_id, c.marca_id, c.marca_texto, c.modelo_id, c.modelo_texto, c.color_id, c.color_texto
      FROM evento_ciudadanos c
      WHERE COALESCE(c.placa, c.tipo_vehiculo_id, c.marca_id, c.marca_texto, c.modelo_id, c.modelo_texto, c.color_id, c.color_texto) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM evento_ciudadanos c2
          WHERE c2.evento_id = c.evento_id AND c2.placa = c.placa AND c2.id < c.id
        );

      UPDATE evento_ciudadanos SET vehiculo_id = (
        SELECT v.id FROM evento_vehiculos v
        WHERE v.evento_id = evento_ciudadanos.evento_id
          AND (v.clave = 'migrado-' || evento_ciudadanos.id
               OR (evento_ciudadanos.placa IS NOT NULL AND v.placa = evento_ciudadanos.placa))
        ORDER BY v.id LIMIT 1
      )
      WHERE COALESCE(placa, tipo_vehiculo_id, marca_id, marca_texto, modelo_id, modelo_texto, color_id, color_texto) IS NOT NULL;

      ALTER TABLE evento_ciudadanos DROP COLUMN placa;
      ALTER TABLE evento_ciudadanos DROP COLUMN tipo_vehiculo_id;
      ALTER TABLE evento_ciudadanos DROP COLUMN marca_id;
      ALTER TABLE evento_ciudadanos DROP COLUMN marca_texto;
      ALTER TABLE evento_ciudadanos DROP COLUMN modelo_id;
      ALTER TABLE evento_ciudadanos DROP COLUMN modelo_texto;
      ALTER TABLE evento_ciudadanos DROP COLUMN color_id;
      ALTER TABLE evento_ciudadanos DROP COLUMN color_texto;

      CREATE TABLE cat_prefijos_placa (
        id INTEGER PRIMARY KEY,
        prefijo TEXT NOT NULL,
        nombre TEXT NOT NULL,
        patron TEXT NOT NULL,
        ejemplo TEXT NOT NULL
      );
      -- Sin filas para un prefijo = cualquier tipo de vehículo.
      CREATE TABLE cat_prefijo_placa_tipos (
        prefijo_placa_id INTEGER NOT NULL,
        tipo_vehiculo_id INTEGER NOT NULL,
        PRIMARY KEY (prefijo_placa_id, tipo_vehiculo_id)
      );

      -- La versión guardada no traía los prefijos: se altera para que la API la vea distinta y
      -- mande el paquete completo (mientras tanto se siguen usando los catálogos guardados).
      UPDATE catalogos_meta SET valor = valor || '-v4' WHERE clave = 'version';
    `);
  }

  if (currentVersion < 6) {
    // v6: tipos de evento por vehículo y por persona, como arreglo JSON de Ids (se leen y escriben
    // siempre junto con su fila). Los eventos guardados antes conservan sus tipos en evento_tipos:
    // el formulario los muestra como "otros tipos atendidos en el lugar".
    await db.execAsync(`
      ALTER TABLE evento_vehiculos ADD COLUMN tipo_evento_ids TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE evento_ciudadanos ADD COLUMN tipo_evento_ids TEXT NOT NULL DEFAULT '[]';
    `);
  }

  if (currentVersion < 7) {
    // v7: edad de la persona en años (NULL = no indicada).
    await db.execAsync('ALTER TABLE evento_ciudadanos ADD COLUMN edad INTEGER');
  }

  if (currentVersion < 8) {
    // v8: foto de la placa / de la cédula, pendiente de subir como evidencia al enviar el evento.
    //  - foto_uri: archivo en la carpeta de documentos de la app (features/scan/fotos.ts).
    //  - foto_request_id: clave de idempotencia de la subida (un reintento no la duplica).
    await db.execAsync(`
      ALTER TABLE evento_vehiculos ADD COLUMN foto_uri TEXT;
      ALTER TABLE evento_vehiculos ADD COLUMN foto_request_id TEXT;
      ALTER TABLE evento_ciudadanos ADD COLUMN foto_uri TEXT;
      ALTER TABLE evento_ciudadanos ADD COLUMN foto_request_id TEXT;
    `);
  }

  if (currentVersion < 9) {
    // v9: la unidad puede operar con un componente (segundo agente). agente_atiende_id es el
    // agente que atiende el evento (el de la sesión o su componente); NULL = el de la sesión.
    // agente_id sigue siendo el dueño del evento en el dispositivo (la sesión que lo registró).
    //
    // Las ramas componente-unidad y ocr-reconocimiento-texto usaron ambas la v6 para cambios
    // distintos: un dispositivo que quedó en la v6 de componente-unidad no tiene las columnas de
    // la v6–v8 de arriba (y uno de ocr no tiene agente_atiende_id). Por eso aquí se agrega lo que
    // falte en cada tabla en lugar de un ALTER fijo.
    await agregarColumnasFaltantes(db, 'eventos', { agente_atiende_id: 'INTEGER' });
    await agregarColumnasFaltantes(db, 'evento_vehiculos', {
      tipo_evento_ids: "TEXT NOT NULL DEFAULT '[]'",
      foto_uri: 'TEXT',
      foto_request_id: 'TEXT',
    });
    await agregarColumnasFaltantes(db, 'evento_ciudadanos', {
      tipo_evento_ids: "TEXT NOT NULL DEFAULT '[]'",
      edad: 'INTEGER',
      foto_uri: 'TEXT',
      foto_request_id: 'TEXT',
    });
  }

  if (currentVersion < 10) {
    // v10: prehospitalaria (ambulancias).
    //  - cat_hospitales: centros de salud a los que se traslada al paciente (catálogo de la API).
    //  - atenciones_prehospitalarias: atenciones que la ambulancia registra en un evento del centro (de
    //    la vial o asignado), una fila por evento y sesión. Los pacientes y sus atenciones van como JSON
    //    (siempre se leen y escriben juntos, como el formulario): borrador hasta enviarse a
    //    PUT /api/eventos/{id}/atenciones; si no hay señal queda en cola y se reintenta.
    //    retirar = 1: al enviarlas, la ambulancia también termina su parte (PATCH retirar-apoyo).
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS cat_hospitales (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, provincia_id INTEGER);

      CREATE TABLE IF NOT EXISTS atenciones_prehospitalarias (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        evento_server_id INTEGER NOT NULL,
        agente_id INTEGER NOT NULL,
        unidad_id INTEGER NOT NULL,
        pacientes TEXT NOT NULL DEFAULT '[]',
        retirar INTEGER NOT NULL DEFAULT 0,
        -- 2 borrador (aún se está llenando), 0 lista y pendiente de enviar, 1 confirmada por la API.
        synced INTEGER NOT NULL DEFAULT 0,
        sync_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (evento_server_id, agente_id, unidad_id)
      );

      -- La versión guardada no traía hospitales: se altera para que la API mande el paquete completo.
      UPDATE catalogos_meta SET valor = valor || '-v10' WHERE clave = 'version';
    `);
  }

  if (currentVersion < 11) {
    // v11: cambios_pendientes = 1 cuando se editó un evento que la central ya tiene (publicado con el reporte
    // rápido o asignado) y esos cambios aún no le llegan; se envían solos (PUT sin cierre) al haber señal.
    await agregarColumnasFaltantes(db, 'eventos', { cambios_pendientes: 'INTEGER NOT NULL DEFAULT 0' });
  }

  if (currentVersion < 12) {
    // v12: envio_rechazado = 1 cuando la API rechazó el envío con un error que no se arregla solo (4xx de
    // validación, permiso, no encontrado, conflicto). El envío automático no lo reintenta; vuelve a 0 cuando
    // el agente lo edita, lo vuelve a cerrar o lo envía a mano.
    await agregarColumnasFaltantes(db, 'eventos', { envio_rechazado: 'INTEGER NOT NULL DEFAULT 0' });
  }

  await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}

async function agregarColumnasFaltantes(db: SQLiteDatabase, tabla: string, columnas: Record<string, string>) {
  const existentes = new Set(
    (await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tabla})`)).map((c) => c.name),
  );
  for (const [nombre, tipo] of Object.entries(columnas)) {
    if (!existentes.has(nombre)) await db.execAsync(`ALTER TABLE ${tabla} ADD COLUMN ${nombre} ${tipo}`);
  }
}
