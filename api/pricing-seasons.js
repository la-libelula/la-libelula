import { verifyGlobalAuth } from '../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../lib/server/supabaseAdmin.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ALLOWED_POST_FIELDS = new Set([
  'house_id',
  'name',
  'start_date',
  'end_date',
  'price_weekday',
  'price_weekend',
  'min_stay',
  'price_weekly',
  'price_monthly'
]);

const ALLOWED_PATCH_FIELDS = new Set([
  'name',
  'start_date',
  'end_date',
  'price_weekday',
  'price_weekend',
  'min_stay',
  'price_weekly',
  'price_monthly'
]);

const FORBIDDEN_PATCH_FIELDS = new Set([
  'house_id',
  'id',
  'created_at',
  'updated_at'
]);

function isValidDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_REGEX.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && (date.getUTCMonth() + 1) === m && date.getUTCDate() === d;
}

function validateSeasonValues(fields, isFullValidation = true) {
  if (isFullValidation || fields.house_id !== undefined) {
    if (fields.house_id !== 'gredos' && fields.house_id !== 'valles') {
      return 'house_id debe ser "gredos" o "valles".';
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

  if (isFullValidation || fields.start_date !== undefined) {
    if (!isValidDate(fields.start_date)) {
      return 'start_date debe tener un formato YYYY-MM-DD válido.';
    }
  }

  if (isFullValidation || fields.end_date !== undefined) {
    if (!isValidDate(fields.end_date)) {
      return 'end_date debe tener un formato YYYY-MM-DD válido.';
    }
  }

  if (fields.start_date && fields.end_date) {
    if (fields.end_date < fields.start_date) {
      return 'end_date no puede ser anterior a start_date.';
    }
  }

  const numericPositiveFields = ['price_weekday', 'price_weekend', 'price_weekly', 'price_monthly'];
  for (const f of numericPositiveFields) {
    if (isFullValidation || fields[f] !== undefined) {
      const val = Number(fields[f]);
      if (typeof fields[f] === 'boolean' || isNaN(val) || !isFinite(val) || val <= 0) {
        return `El campo ${f} debe ser un número finito mayor que 0.`;
      }
    }
  }

  if (isFullValidation || fields.min_stay !== undefined) {
    const val = Number(fields.min_stay);
    if (typeof fields.min_stay === 'boolean' || isNaN(val) || !Number.isInteger(val) || val < 1) {
      return 'min_stay debe ser un número entero mayor o igual a 1.';
    }
  }

  return null;
}

function handleDatabaseError(res, error) {
  console.error('[pricing-seasons API error]', error?.code, error?.message || error);
  if (error?.code === '23P01' || error?.message?.includes('pricing_seasons_no_overlap')) {
    return res.status(409).json({
      error: 'Las fechas se solapan con otra temporada existente para esta casa.',
      code: '23P01'
    });
  }
  return res.status(500).json({
    error: 'Error interno al procesar la operación en la base de datos.'
  });
}

export default async function handler(req, res) {
  res.setHeader('Allow', 'POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

  if (req.method !== 'POST' && req.method !== 'PATCH' && req.method !== 'DELETE') {
    return res.status(405).json({
      error: 'Método no permitido. Utilizar POST, PATCH o DELETE.'
    });
  }

  // 1. Verificación obligatoria de autenticación y autorización
  const authResult = await verifyGlobalAuth(req);
  if (authResult.status !== 200) {
    return res.status(authResult.status).json({ error: authResult.error });
  }

  const supabase = getSupabaseBackendClient();

  // 2. Operación POST (Crear temporada)
  if (req.method === 'POST') {
    const body = req.body || {};
    const bodyKeys = Object.keys(body);

    const unknownKeys = bodyKeys.filter(k => !ALLOWED_POST_FIELDS.has(k));
    if (unknownKeys.length > 0) {
      return res.status(400).json({
        error: `Campo no permitido o desconocido: ${unknownKeys.join(', ')}`
      });
    }

    for (const f of ALLOWED_POST_FIELDS) {
      if (body[f] === undefined || body[f] === null || body[f] === '') {
        return res.status(400).json({
          error: `El campo obligatorio "${f}" no ha sido proporcionado.`
        });
      }
    }

    const valError = validateSeasonValues(body, true);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const cleanPayload = {
      house_id: body.house_id,
      name: body.name.trim(),
      start_date: body.start_date,
      end_date: body.end_date,
      price_weekday: Number(body.price_weekday),
      price_weekend: Number(body.price_weekend),
      min_stay: parseInt(body.min_stay, 10),
      price_weekly: Number(body.price_weekly),
      price_monthly: Number(body.price_monthly)
    };

    const { data, error } = await supabase
      .from('pricing_seasons')
      .insert([cleanPayload])
      .select()
      .single();

    if (error) {
      return handleDatabaseError(res, error);
    }

    return res.status(201).json(data);
  }

  // 3. Operación PATCH (Editar temporada)
  if (req.method === 'PATCH') {
    const id = req.query?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    const body = req.body || {};
    const bodyKeys = Object.keys(body);

    if (bodyKeys.length === 0) {
      return res.status(400).json({
        error: 'No se han proporcionado campos para actualizar.'
      });
    }

    for (const k of bodyKeys) {
      if (FORBIDDEN_PATCH_FIELDS.has(k)) {
        return res.status(400).json({
          error: `El campo "${k}" no está permitido en modificaciones (PATCH).`
        });
      }
      if (!ALLOWED_PATCH_FIELDS.has(k)) {
        return res.status(400).json({
          error: `Campo desconocido o no permitido: "${k}".`
        });
      }
    }

    // Obtener temporada actual para validar consistencia final
    const { data: currentSeason, error: fetchError } = await supabase
      .from('pricing_seasons')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) {
      return handleDatabaseError(res, fetchError);
    }
    if (!currentSeason) {
      return res.status(404).json({
        error: 'Temporada no encontrada.'
      });
    }

    const merged = {
      ...currentSeason,
      ...body,
      house_id: currentSeason.house_id,
      id: currentSeason.id
    };

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return res.status(400).json({ error: 'name debe ser un texto no vacío.' });
      }
      merged.name = body.name.trim();
    }

    const valError = validateSeasonValues(merged, true);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const updatePayload = {};
    if (body.name !== undefined) updatePayload.name = body.name.trim();
    if (body.start_date !== undefined) updatePayload.start_date = body.start_date;
    if (body.end_date !== undefined) updatePayload.end_date = body.end_date;
    if (body.price_weekday !== undefined) updatePayload.price_weekday = Number(body.price_weekday);
    if (body.price_weekend !== undefined) updatePayload.price_weekend = Number(body.price_weekend);
    if (body.min_stay !== undefined) updatePayload.min_stay = parseInt(body.min_stay, 10);
    if (body.price_weekly !== undefined) updatePayload.price_weekly = Number(body.price_weekly);
    if (body.price_monthly !== undefined) updatePayload.price_monthly = Number(body.price_monthly);

    const { data: updatedSeason, error: updateError } = await supabase
      .from('pricing_seasons')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (updateError) {
      return handleDatabaseError(res, updateError);
    }

    return res.status(200).json(updatedSeason);
  }

  // 4. Operación DELETE (Eliminar temporada)
  if (req.method === 'DELETE') {
    const id = req.query?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    const { data: deletedRow, error: deleteError } = await supabase
      .from('pricing_seasons')
      .delete()
      .eq('id', id)
      .select()
      .maybeSingle();

    if (deleteError) {
      return handleDatabaseError(res, deleteError);
    }

    if (!deletedRow) {
      return res.status(404).json({
        error: 'Temporada no encontrada o ya eliminada.'
      });
    }

    return res.status(200).json({ success: true, id });
  }
}