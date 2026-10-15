import { verifyGlobalAuth } from '../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../lib/server/supabaseAdmin.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const REQUIRED_POST_FIELDS = [
  'house_id',
  'date',
  'name',
  'amount'
];

const ALLOWED_POST_FIELDS = new Set([
  ...REQUIRED_POST_FIELDS,
  'applies_to',
  'is_active'
]);

const ALLOWED_PATCH_FIELDS = new Set([
  'date',
  'name',
  'amount',
  'applies_to',
  'is_active'
]);

const FORBIDDEN_PATCH_FIELDS = new Set([
  'house_id',
  'id',
  'created_at',
  'updated_at'
]);

const VALID_APPLIES_TO = new Set(['weekly', 'monthly', 'both']);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function isValidDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_REGEX.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && (date.getUTCMonth() + 1) === m && date.getUTCDate() === d;
}

export function validateSupplementValues(fields, isFullValidation = true) {
  if (isFullValidation || fields.house_id !== undefined) {
    if (fields.house_id !== 'gredos' && fields.house_id !== 'valles') {
      return 'house_id debe ser "gredos" o "valles".';
    }
  }

  if (isFullValidation || fields.date !== undefined) {
    if (!isValidDate(fields.date)) {
      return 'date debe ser una fecha válida en formato YYYY-MM-DD.';
    }
  }

  if (isFullValidation || fields.name !== undefined) {
    if (typeof fields.name !== 'string' || !fields.name.trim()) {
      return 'name debe ser un texto no vacío.';
    }
    if (fields.name.trim().length > 100) {
      return 'name no puede superar los 100 caracteres.';
    }
  }

  if (isFullValidation || fields.amount !== undefined) {
    if (
      fields.amount === '' ||
      fields.amount === null ||
      typeof fields.amount === 'boolean' ||
      typeof fields.amount === 'object'
    ) {
      return 'amount debe ser un número finito mayor que 0.';
    }
    const val = Number(fields.amount);
    if (Number.isNaN(val) || !Number.isFinite(val) || val <= 0) {
      return 'amount debe ser un número finito mayor que 0.';
    }
    const rounded = Math.round(val * 100) / 100;
    if (Math.abs(val - rounded) > 0.00001) {
      return 'amount no puede tener más de 2 decimales.';
    }
  }

  if (fields.applies_to !== undefined && fields.applies_to !== null) {
    if (typeof fields.applies_to !== 'string' || !VALID_APPLIES_TO.has(fields.applies_to.trim().toLowerCase())) {
      return 'applies_to debe ser "weekly", "monthly" o "both".';
    }
  }

  if (fields.is_active !== undefined && fields.is_active !== null) {
    if (typeof fields.is_active !== 'boolean') {
      return 'is_active debe ser un booleano (true o false).';
    }
  }

  return null;
}

function handleDatabaseError(res, error) {
  console.error('[pricing-package-supplements API error]', error?.code, error?.message || error);
  if (error?.code === '42P01' || error?.message?.includes('does not exist') || error?.message?.includes('relation "pricing_package_supplements"')) {
    return res.status(503).json({
      error: 'La tabla de suplementos de paquete aún no está inicializada en la base de datos.',
      code: 'TABLE_NOT_INITIALIZED'
    });
  }
  if (error?.code === '23505' || error?.message?.includes('pricing_package_supplements_unique_house_date_name')) {
    return res.status(409).json({
      error: 'Ya existe un suplemento con el mismo concepto para esta casa en la fecha seleccionada.',
      code: '23505'
    });
  }
  if (error?.code === '23514') {
    return res.status(400).json({
      error: 'Los datos proporcionados violan una restricción de comprobación en la base de datos.',
      code: '23514'
    });
  }
  if (error?.code === '23503') {
    return res.status(400).json({
      error: 'La casa especificada no existe en el catálogo maestro.',
      code: '23503'
    });
  }
  return res.status(500).json({
    error: 'Error interno del servidor al procesar la solicitud en la base de datos.',
    code: error?.code || 'INTERNAL_ERROR'
  });
}

export default async function handler(req, res, testDeps = {}) {
  const checkAuth = testDeps?.verifyGlobalAuth || verifyGlobalAuth;
  const getSupabase = testDeps?.getSupabaseBackendClient || getSupabaseBackendClient;

  // Evaluación de entorno y capacidades del servidor (FASE P7-E5A.7B)
  const env = testDeps?.env || process.env;
  const isPreviewEnv = env.VERCEL_ENV === 'preview';
  const isWriteFlagEnabled = env.ENABLE_PACKAGE_SUPPLEMENT_WRITES === 'true';
  const writesAllowed = isPreviewEnv && isWriteFlagEnabled;

  if (typeof res?.setHeader === 'function') {
    res.setHeader('Access-Control-Expose-Headers', 'X-Package-Supplements-Writes');
    res.setHeader('X-Package-Supplements-Writes', writesAllowed ? 'enabled' : 'disabled');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  }

  // 1. Operación GET (Lectura: pública para activos, administrativa para todos/inactivos)
  if (req.method === 'GET') {
    const { house_id, is_active, check_writes } = req.query || {};

    // 1.0 Consulta de capacidad administrativa de escritura (Solo lectura, protegida y sin efectos secundarios)
    if (check_writes === 'true' || check_writes === true) {
      const authResult = await checkAuth(req);
      if (!authResult || authResult.status !== 200) {
        return res.status(authResult?.status || 401).json({
          ok: false,
          writes_enabled: false,
          error: authResult?.error || 'No autorizado para consultar capacidades administrativas.'
        });
      }

      return res.status(200).json({
        ok: true,
        writes_enabled: writesAllowed,
        environment: env.VERCEL_ENV || 'development',
        reason: writesAllowed
          ? 'Entorno Preview con salvaguarda de escritura habilitada.'
          : (isPreviewEnv
              ? 'Salvaguarda de entorno desactivada en Preview (ENABLE_PACKAGE_SUPPLEMENT_WRITES != true).'
              : 'Operaciones de escritura no permitidas fuera de Preview.')
      });
    }
    if (house_id && house_id !== 'gredos' && house_id !== 'valles') {
      return res.status(400).json({ error: 'house_id debe ser "gredos" o "valles".' });
    }

    const authResult = await checkAuth(req);
    const isAdmin = authResult && authResult.status === 200;

    const supabase = getSupabase();
    let query = supabase.from('pricing_package_supplements').select('*').order('date', { ascending: true });

    if (house_id) {
      query = query.eq('house_id', house_id);
    }

    if (!isAdmin) {
      // Las consultas públicas devuelven exclusivamente suplementos activos
      query = query.eq('is_active', true);
    } else {
      // Las consultas administrativas pueden filtrar activos, inactivos o consultar todos
      if (is_active === 'true' || is_active === true) {
        query = query.eq('is_active', true);
      } else if (is_active === 'false' || is_active === false) {
        query = query.eq('is_active', false);
      }
    }

    const { data, error } = await query;
    if (error) {
      return handleDatabaseError(res, error);
    }
    return res.status(200).json(data || []);
  }

  // 2. Operaciones de Modificación (POST, PATCH, DELETE) requieren autorización administrativa obligatoria
  const authResult = await checkAuth(req);
  if (!authResult || authResult.status !== 200) {
    return res.status(authResult?.status || 401).json({ error: authResult?.error || 'No autorizado.' });
  }

  // 2.1 Barrera estricta de entorno y activación en Servidor (FASE P7-E5A.6E / P7-E5A.7B)
  // Las escrituras se rechazan con HTTP 403 y código WRITE_OPERATIONS_DISABLED
  // salvo que se cumplan simultáneamente:
  // - process.env.VERCEL_ENV === 'preview'
  // - process.env.ENABLE_PACKAGE_SUPPLEMENT_WRITES === 'true'
  // - verifyGlobalAuth confirma un administrador autorizado (comprobado arriba)
  if (!writesAllowed) {
    return res.status(403).json({
      error: 'Operación bloqueada por salvaguarda de entorno: las escrituras de suplementos están deshabilitadas en el servidor.',
      code: 'WRITE_OPERATIONS_DISABLED'
    });
  }

  const supabase = getSupabase();

  // 3. Operación POST (Crear suplemento)
  if (req.method === 'POST') {
    const body = isPlainObject(req.body) ? req.body : {};
    const bodyKeys = Object.keys(body);

    const unknownKeys = bodyKeys.filter(k => !ALLOWED_POST_FIELDS.has(k));
    if (unknownKeys.length > 0) {
      return res.status(400).json({
        error: `Campo no permitido o desconocido: ${unknownKeys.join(', ')}`
      });
    }

    for (const f of REQUIRED_POST_FIELDS) {
      if (body[f] === undefined || body[f] === null || body[f] === '') {
        return res.status(400).json({
          error: `El campo obligatorio "${f}" no ha sido proporcionado.`
        });
      }
    }

    const valError = validateSupplementValues(body, true);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const cleanPayload = {
      house_id: body.house_id,
      date: body.date,
      name: body.name.trim(),
      amount: Math.round(Number(body.amount) * 100) / 100,
      applies_to: body.applies_to ? body.applies_to.trim().toLowerCase() : 'both',
      is_active: body.is_active !== undefined ? Boolean(body.is_active) : true
    };

    const { data, error } = await supabase
      .from('pricing_package_supplements')
      .insert([cleanPayload])
      .select()
      .single();

    if (error) {
      return handleDatabaseError(res, error);
    }

    return res.status(201).json(data);
  }

  // 4. Operación PATCH (Modificar suplemento existente, fecha o reactivar)
  if (req.method === 'PATCH') {
    const id = req.query?.id || req.body?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    const body = isPlainObject(req.body) ? req.body : {};
    const bodyKeys = Object.keys(body);

    const forbidden = bodyKeys.filter(k => FORBIDDEN_PATCH_FIELDS.has(k));
    if (forbidden.length > 0) {
      return res.status(400).json({
        error: `No se permite modificar los campos inmutables: ${forbidden.join(', ')}`
      });
    }

    const unknownKeys = bodyKeys.filter(k => !ALLOWED_PATCH_FIELDS.has(k));
    if (unknownKeys.length > 0) {
      return res.status(400).json({
        error: `Campo no permitido o desconocido: ${unknownKeys.join(', ')}`
      });
    }

    if (bodyKeys.length === 0) {
      return res.status(400).json({
        error: 'Debe proporcionar al menos un campo para actualizar.'
      });
    }

    const valError = validateSupplementValues(body, false);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const updatePayload = {};
    if (body.date !== undefined) updatePayload.date = body.date;
    if (body.name !== undefined) updatePayload.name = body.name.trim();
    if (body.amount !== undefined) updatePayload.amount = Math.round(Number(body.amount) * 100) / 100;
    if (body.applies_to !== undefined) updatePayload.applies_to = body.applies_to.trim().toLowerCase();
    if (body.is_active !== undefined) updatePayload.is_active = Boolean(body.is_active);

    const { data, error } = await supabase
      .from('pricing_package_supplements')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      return handleDatabaseError(res, error);
    }

    if (!data) {
      return res.status(404).json({
        error: 'Suplemento no encontrado o ya eliminado.'
      });
    }

    return res.status(200).json(data);
  }

  // 5. Operación DELETE (Desactivación lógica segura por defecto)
  if (req.method === 'DELETE') {
    const id = req.query?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    // El borrado físico está estrictamente deshabilitado para evitar pérdida accidental de datos históricos
    if (req.query?.hard === 'true' || req.query?.force === 'true') {
      return res.status(403).json({
        error: 'El borrado físico está deshabilitado por política de seguridad para preservar el histórico de reservas. Utilice la desactivación lógica.',
        code: 'HARD_DELETE_DISABLED'
      });
    }

    // Por defecto: Desactivación lógica (is_active = false)
    const { data, error } = await supabase
      .from('pricing_package_supplements')
      .update({ is_active: false })
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) {
      return handleDatabaseError(res, error);
    }

    if (!data) {
      return res.status(404).json({
        error: 'Suplemento no encontrado o ya eliminado.'
      });
    }

    return res.status(200).json({
      success: true,
      id,
      is_active: false,
      mode: 'soft_delete',
      data
    });
  }

  return res.status(405).json({ error: `Método ${req.method} no permitido.` });
}
