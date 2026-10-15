import { verifyGlobalAuth } from '../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../lib/server/supabaseAdmin.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const REQUIRED_POST_FIELDS = [
  'house_id',
  'name',
  'start_date',
  'end_date'
];

const ALLOWED_POST_FIELDS = new Set([
  ...REQUIRED_POST_FIELDS,
  'price_per_night',
  'min_stay',
  'daily_rates'
]);

const ALLOWED_PATCH_FIELDS = new Set([
  'name',
  'start_date',
  'end_date',
  'price_per_night',
  'min_stay',
  'daily_rates'
]);

const FORBIDDEN_PATCH_FIELDS = new Set([
  'house_id',
  'id',
  'created_at',
  'updated_at'
]);

const ALLOWED_DAILY_RATE_ENTRY_FIELDS = new Set([
  'price',
  'min_stay'
]);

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

export function validateDailyRates(dailyRates, startDate, endDate) {
  if (dailyRates === undefined || dailyRates === null) {
    return null;
  }

  if (!isPlainObject(dailyRates)) {
    return 'daily_rates debe ser un objeto JSON plano o null.';
  }

  const dateKeys = Object.keys(dailyRates);
  for (const dateKey of dateKeys) {
    if (!isValidDate(dateKey)) {
      return `La clave "${dateKey}" en daily_rates debe ser una fecha real en formato YYYY-MM-DD.`;
    }

    if (startDate && endDate && (dateKey < startDate || dateKey > endDate)) {
      return `La fecha "${dateKey}" en daily_rates queda fuera del intervalo del periodo especial (${startDate} a ${endDate}).`;
    }

    const entry = dailyRates[dateKey];
    if (!isPlainObject(entry)) {
      return `La configuración diaria de "${dateKey}" en daily_rates debe ser un objeto JSON plano.`;
    }

    const entryKeys = Object.keys(entry);
    const unknownEntryKeys = entryKeys.filter(k => !ALLOWED_DAILY_RATE_ENTRY_FIELDS.has(k));
    if (unknownEntryKeys.length > 0) {
      return `Propiedad no permitida en daily_rates["${dateKey}"]: ${unknownEntryKeys.join(', ')}`;
    }

    if (!Object.prototype.hasOwnProperty.call(entry, 'price') || entry.price === undefined) {
      return `El precio de daily_rates["${dateKey}"] debe ser null o un número finito mayor que 0.`;
    }
    if (entry.price !== null) {
      if (
        entry.price === '' ||
        typeof entry.price === 'boolean' ||
        typeof entry.price === 'object'
      ) {
        return `El precio de daily_rates["${dateKey}"] debe ser null o un número finito mayor que 0.`;
      }
      const priceVal = Number(entry.price);
      if (Number.isNaN(priceVal) || !Number.isFinite(priceVal) || priceVal <= 0) {
        return `El precio de daily_rates["${dateKey}"] debe ser null o un número finito mayor que 0.`;
      }
    }

    if (!Object.prototype.hasOwnProperty.call(entry, 'min_stay') || entry.min_stay === undefined) {
      return `La estancia mínima de daily_rates["${dateKey}"] debe ser null o un número entero mayor o igual a 1.`;
    }
    if (entry.min_stay !== null) {
      if (
        entry.min_stay === '' ||
        typeof entry.min_stay === 'boolean' ||
        typeof entry.min_stay === 'object'
      ) {
        return `La estancia mínima de daily_rates["${dateKey}"] debe ser null o un número entero mayor o igual a 1.`;
      }
      const minStayVal = Number(entry.min_stay);
      if (Number.isNaN(minStayVal) || !Number.isInteger(minStayVal) || minStayVal < 1) {
        return `La estancia mínima de daily_rates["${dateKey}"] debe ser null o un número entero mayor o igual a 1.`;
      }
    }
  }

  return null;
}

export function normalizeDailyRates(dailyRates) {
  if (dailyRates === undefined) return undefined;
  if (dailyRates === null) return null;

  const normalized = {};
  const sortedDates = Object.keys(dailyRates).sort();
  for (const dateKey of sortedDates) {
    const entry = dailyRates[dateKey];
    normalized[dateKey] = {
      price: entry.price === null ? null : Number(entry.price),
      min_stay: entry.min_stay === null ? null : parseInt(entry.min_stay, 10)
    };
  }
  return normalized;
}

export function validateSpecialPeriodValues(fields, isFullValidation = true) {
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

  if (fields.price_per_night !== undefined && fields.price_per_night !== null) {
    if (
      fields.price_per_night === '' ||
      typeof fields.price_per_night === 'boolean' ||
      typeof fields.price_per_night === 'object'
    ) {
      return 'price_per_night debe ser null o un número finito mayor que 0.';
    }
    const val = Number(fields.price_per_night);
    if (Number.isNaN(val) || !Number.isFinite(val) || val <= 0) {
      return 'price_per_night debe ser null o un número finito mayor que 0.';
    }
  }

  if (fields.min_stay !== undefined && fields.min_stay !== null) {
    if (
      fields.min_stay === '' ||
      typeof fields.min_stay === 'boolean' ||
      typeof fields.min_stay === 'object'
    ) {
      return 'min_stay debe ser null o un número entero mayor o igual a 1.';
    }
    const val = Number(fields.min_stay);
    if (Number.isNaN(val) || !Number.isInteger(val) || val < 1) {
      return 'min_stay debe ser null o un número entero mayor o igual a 1.';
    }
  }

  if (fields.daily_rates !== undefined) {
    const dailyRatesError = validateDailyRates(fields.daily_rates, fields.start_date, fields.end_date);
    if (dailyRatesError) {
      return dailyRatesError;
    }
  }

  if (isFullValidation) {
    const hasHeaderPrice = fields.price_per_night !== undefined && fields.price_per_night !== null;
    const hasHeaderMinStay = fields.min_stay !== undefined && fields.min_stay !== null;

    if (fields.daily_rates === undefined || fields.daily_rates === null) {
      if (!hasHeaderPrice && !hasHeaderMinStay) {
        return 'El periodo especial no puede estar vacío: debe definir al menos un precio por noche o una estancia mínima.';
      }
    } else if (isPlainObject(fields.daily_rates)) {
      const hasAnyActiveDailyRule = Object.values(fields.daily_rates).some(
        entry => isPlainObject(entry) && (entry.price !== null || entry.min_stay !== null)
      );
      if (!hasAnyActiveDailyRule) {
        return 'El periodo especial no puede estar vacío: al menos un día en daily_rates debe definir un precio o una estancia mínima.';
      }
    }
  }

  return null;
}

function handleDatabaseError(res, error) {
  console.error('[pricing-special-periods API error]', error?.code, error?.message || error);
  if (error?.code === '23P01' || error?.message?.includes('pricing_special_periods_no_overlap')) {
    return res.status(409).json({
      error: 'Las fechas indicadas se solapan con otro Periodo Especial existente para esta casa.',
      code: '23P01'
    });
  }
  if (error?.code === '23514') {
    return res.status(400).json({
      error: 'Los datos del periodo especial incumplen las restricciones de validación.',
      code: '23514'
    });
  }
  return res.status(500).json({
    error: 'Error interno al procesar la operación en la base de datos.'
  });
}

export default async function handler(req, res, testDeps = null) {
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
  const verifyAuth = testDeps?.verifyGlobalAuth || verifyGlobalAuth;
  const authResult = await verifyAuth(req);
  if (authResult.status !== 200) {
    return res.status(authResult.status).json({ error: authResult.error });
  }

  const getSupabase = testDeps?.getSupabaseBackendClient || getSupabaseBackendClient;
  const supabase = getSupabase();

  // 2. Operación POST (Crear periodo especial)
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

    const valError = validateSpecialPeriodValues(body, true);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const cleanPayload = {
      house_id: body.house_id,
      name: body.name.trim(),
      start_date: body.start_date,
      end_date: body.end_date,
      price_per_night: (body.price_per_night === undefined || body.price_per_night === null)
        ? null
        : Number(body.price_per_night),
      min_stay: (body.min_stay === undefined || body.min_stay === null)
        ? null
        : parseInt(body.min_stay, 10)
    };

    if (body.daily_rates !== undefined) {
      cleanPayload.daily_rates = normalizeDailyRates(body.daily_rates);
    }

    const { data, error } = await supabase
      .from('pricing_special_periods')
      .insert([cleanPayload])
      .select()
      .single();

    if (error) {
      return handleDatabaseError(res, error);
    }

    return res.status(201).json(data);
  }

  // 3. Operación PATCH (Editar periodo especial)
  if (req.method === 'PATCH') {
    const id = req.query?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    const body = isPlainObject(req.body) ? req.body : {};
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

    // Obtener periodo especial actual para validar consistencia final
    const { data: currentPeriod, error: fetchError } = await supabase
      .from('pricing_special_periods')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) {
      return handleDatabaseError(res, fetchError);
    }
    if (!currentPeriod) {
      return res.status(404).json({
        error: 'Periodo especial no encontrado.'
      });
    }

    const merged = {
      ...currentPeriod,
      ...body,
      house_id: currentPeriod.house_id,
      id: currentPeriod.id
    };

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return res.status(400).json({ error: 'name debe ser un texto no vacío.' });
      }
      merged.name = body.name.trim();
    }

    const valError = validateSpecialPeriodValues(merged, true);
    if (valError) {
      return res.status(400).json({ error: valError });
    }

    const updatePayload = {};
    if (body.name !== undefined) updatePayload.name = body.name.trim();
    if (body.start_date !== undefined) updatePayload.start_date = body.start_date;
    if (body.end_date !== undefined) updatePayload.end_date = body.end_date;
    if (body.price_per_night !== undefined) {
      updatePayload.price_per_night = body.price_per_night === null
        ? null
        : Number(body.price_per_night);
    }
    if (body.min_stay !== undefined) {
      updatePayload.min_stay = body.min_stay === null
        ? null
        : parseInt(body.min_stay, 10);
    }
    if (body.daily_rates !== undefined) {
      updatePayload.daily_rates = normalizeDailyRates(body.daily_rates);
    }

    const { data: updatedPeriod, error: updateError } = await supabase
      .from('pricing_special_periods')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (updateError) {
      return handleDatabaseError(res, updateError);
    }

    return res.status(200).json(updatedPeriod);
  }

  // 4. Operación DELETE (Eliminar periodo especial)
  if (req.method === 'DELETE') {
    const id = req.query?.id;
    if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
      return res.status(400).json({
        error: 'Parámetro id obligatorio debe ser un UUID válido.'
      });
    }

    const { data: deletedRow, error: deleteError } = await supabase
      .from('pricing_special_periods')
      .delete()
      .eq('id', id)
      .select()
      .maybeSingle();

    if (deleteError) {
      return handleDatabaseError(res, deleteError);
    }

    if (!deletedRow) {
      return res.status(404).json({
        error: 'Periodo especial no encontrado o ya eliminado.'
      });
    }

    return res.status(200).json({ success: true, id });
  }
}
