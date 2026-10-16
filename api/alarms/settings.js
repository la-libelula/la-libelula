import { verifyGlobalAuth } from '../../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../../lib/server/supabaseAdmin.js';
import { executeReconciliation } from '../../lib/server/alarmReconciliation.js';

const VALID_HOUSES = new Set(['gredos', 'valles']);
const VALID_ALARM_TYPES = new Set(['heating', 'fridge', 'hot_water', 'outdoor_light']);
const ALLOWED_PATCH_FIELDS = new Set(['id', 'house_id', 'alarm_type', 'is_enabled', 'days_before', 'alarm_time']);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export default async function handler(req, res, testDeps = {}) {
  const checkAuth = testDeps?.verifyGlobalAuth || verifyGlobalAuth;
  const getSupabase = testDeps?.getSupabaseBackendClient || getSupabaseBackendClient;

  if (typeof res?.setHeader === 'function') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, PATCH, OPTIONS');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET' && req.method !== 'PATCH') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET o PATCH.' });
  }

  const authResult = await checkAuth(req);
  if (!authResult || authResult.status !== 200) {
    return res.status(authResult?.status || 401).json({
      ok: false,
      error: authResult?.error || 'No autorizado para acceder a la configuración de alarmas.'
    });
  }

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    console.error('[alarms/settings] Error inicializando cliente Supabase:', err?.message);
    return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
  }

  // Operación GET: Devolver todas las configuraciones ordenadas
  if (req.method === 'GET') {
    try {
      const { data, error } = await supabase
        .from('alarm_settings')
        .select('id, house_id, alarm_type, is_enabled, days_before, alarm_time, updated_at')
        .order('house_id', { ascending: true })
        .order('alarm_type', { ascending: true });

      if (error) {
        console.error('[alarms/settings] Error en consulta GET:', error?.message);
        return res.status(500).json({ ok: false, error: 'No se pudieron cargar las configuraciones de alarmas.' });
      }

      return res.status(200).json({ ok: true, settings: data });
    } catch (err) {
      console.error('[alarms/settings] Error inesperado en GET:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al cargar las configuraciones.' });
    }
  }

  // Operación PATCH: Actualizar una configuración existente de forma atómica y validada
  if (req.method === 'PATCH') {
    const body = req.body;
    if (!isPlainObject(body)) {
      return res.status(400).json({
        ok: false,
        error: 'El cuerpo de la solicitud debe ser un objeto JSON válido.'
      });
    }

    // Verificar campos no permitidos
    for (const key of Object.keys(body)) {
      if (!ALLOWED_PATCH_FIELDS.has(key)) {
        return res.status(400).json({
          ok: false,
          error: `Campo no permitido en la solicitud: "${key}".`
        });
      }
    }

    const { id, house_id, alarm_type, is_enabled, days_before, alarm_time } = body;

    // Validación de ID
    if (!id || typeof id !== 'string' || id.trim().length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'El parámetro "id" es obligatorio y debe ser un identificador válido.'
      });
    }

    // Validación de house_id (si se incluye)
    if (house_id !== undefined && !VALID_HOUSES.has(house_id)) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "house_id" debe ser "gredos" o "valles".'
      });
    }

    // Validación de alarm_type (si se incluye)
    if (alarm_type !== undefined && !VALID_ALARM_TYPES.has(alarm_type)) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "alarm_type" debe ser "heating", "fridge", "hot_water" o "outdoor_light".'
      });
    }

    // Validación de is_enabled
    if (typeof is_enabled !== 'boolean') {
      return res.status(400).json({
        ok: false,
        error: 'El campo "is_enabled" es obligatorio y debe ser un booleano (true o false).'
      });
    }

    // Validación de days_before
    if (!Number.isInteger(days_before) || days_before < 0 || days_before > 7) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "days_before" es obligatorio y debe ser un número entero entre 0 y 7.'
      });
    }

    // Validación y normalización de alarm_time
    if (typeof alarm_time !== 'string') {
      return res.status(400).json({
        ok: false,
        error: 'El campo "alarm_time" es obligatorio y debe ser una cadena con formato HH:MM.'
      });
    }

    let normalizedAlarmTime = alarm_time.trim();
    // Aceptar formato HH:MM:SS y recortar a HH:MM si es válido
    if (/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(normalizedAlarmTime)) {
      normalizedAlarmTime = normalizedAlarmTime.slice(0, 5);
    }

    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(normalizedAlarmTime)) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "alarm_time" debe tener un formato válido de 24 horas HH:MM (entre 00:00 y 23:59).'
      });
    }

    try {
      // 1. Comprobar que el registro existe y coincide con los identificadores indicados
      const { data: existingSetting, error: fetchErr } = await supabase
        .from('alarm_settings')
        .select('id, house_id, alarm_type')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr) {
        console.error('[alarms/settings] Error verificando existencia de configuración:', fetchErr?.message);
        return res.status(500).json({ ok: false, error: 'Error al verificar la configuración en la base de datos.' });
      }

      if (!existingSetting) {
        return res.status(404).json({
          ok: false,
          error: 'No se encontró la configuración de alarma especificada.'
        });
      }

      if (house_id !== undefined && existingSetting.house_id !== house_id) {
        return res.status(400).json({
          ok: false,
          error: `El house_id "${house_id}" no coincide con la casa registrada para este ajuste.`
        });
      }

      if (alarm_type !== undefined && existingSetting.alarm_type !== alarm_type) {
        return res.status(400).json({
          ok: false,
          error: `El alarm_type "${alarm_type}" no coincide con el tipo de alarma registrado para este ajuste.`
        });
      }

      // 2. Actualizar estrictamente la fila correspondiente en alarm_settings
      const nowIso = new Date().toISOString();
      const { data: updated, error: updateErr } = await supabase
        .from('alarm_settings')
        .update({
          is_enabled,
          days_before,
          alarm_time: normalizedAlarmTime,
          updated_at: nowIso
        })
        .eq('id', id)
        .select('id, house_id, alarm_type, is_enabled, days_before, alarm_time, updated_at');

      if (updateErr) {
        console.error('[alarms/settings] Error ejecutando UPDATE en alarm_settings:', updateErr?.message);
        return res.status(500).json({ ok: false, error: 'No se pudo guardar la configuración en la base de datos.' });
      }

      if (!updated || updated.length === 0) {
        return res.status(404).json({ ok: false, error: 'No se encontró el registro para actualizar.' });
      }

      // 3. Reconciliación inmediata de avisos para la casa afectada
      try {
        const reconcileFn = testDeps?.executeReconciliation || executeReconciliation;
        const reconcileRes = await reconcileFn({
          supabase,
          houseId: existingSetting.house_id
        });

        return res.status(200).json({
          ok: true,
          setting: updated[0],
          reconciliation: reconcileRes?.summary || null
        });
      } catch (recErr) {
        console.error('[alarms/settings] Error en reconciliación automática tras guardar:', recErr?.message);
        return res.status(500).json({
          ok: false,
          warning: 'Configuración guardada, pero la sincronización de avisos en la base de datos falló.',
          error: `Error al sincronizar avisos de alarma: ${recErr?.message || 'Fallo de reconciliación'}`,
          setting: updated[0]
        });
      }
    } catch (err) {
      console.error('[alarms/settings] Error inesperado en PATCH:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al procesar la actualización.' });
    }
  }
}
