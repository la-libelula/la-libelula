import { verifyGlobalAuth } from '../../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../../lib/server/supabaseAdmin.js';
import {
  getKeyboxEncryptionKey,
  encryptKeyboxCode,
  decryptKeyboxCode,
  CODE_REGEX
} from '../../lib/server/keyboxCrypto.js';
import { createStayInViajeros } from '../../lib/server/viajerosAdmin.js';
import { handleInvoicingAction } from '../../lib/server/invoicing/dispatcher.js';

const VALID_HOUSES = new Set(['gredos', 'valles']);
const ALLOWED_PATCH_FIELDS = new Set(['house_id', 'code']);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function validateKeyboxCode(code) {
  if (typeof code !== 'string') {
    return { valid: false, error: 'El código debe ser una cadena de texto.' };
  }
  if (code.length !== 4) {
    return { valid: false, error: 'El código debe tener exactamente 4 caracteres.' };
  }
  if (!CODE_REGEX.test(code)) {
    return { valid: false, error: 'El código solo puede contener dígitos (0-9), asterisco (*) o almohadilla (#).' };
  }
  return { valid: true };
}

export default async function handler(req, res, testDeps = {}) {
  const checkAuth = testDeps?.verifyGlobalAuth || verifyGlobalAuth;
  const getSupabase = testDeps?.getSupabaseBackendClient || getSupabaseBackendClient;
  const getKey = testDeps?.getKeyboxEncryptionKey || getKeyboxEncryptionKey;

  const isKeyboxAction = req.query?.action === 'keybox' || (req.url && req.url.includes('action=keybox'));
  const isSendToViajerosAction =
    req.query?.action === 'send-to-viajeros' || (req.url && req.url.includes('action=send-to-viajeros'));
  const isInvoicingAction =
    (typeof req.query?.action === 'string' && req.query.action.startsWith('invoicing-')) ||
    (req.url && req.url.includes('action=invoicing-'));

  // ---------------------------------------------------------------------------
  // CASO 4: DISPATCHER DE FACTURACIÓN (action=invoicing-*)
  // ---------------------------------------------------------------------------
  if (isInvoicingAction) {
    const runInvoicing = testDeps?.handleInvoicingAction || handleInvoicingAction;
    return runInvoicing(req, res, { checkAuth, getSupabase });
  }

  // ---------------------------------------------------------------------------
  // CASO 3: ENVÍO AUTORIZADO DE ESTANCIA A CHECK-IN RURAL (action=send-to-viajeros)
  // ---------------------------------------------------------------------------
  if (isSendToViajerosAction) {
    if (typeof res?.setHeader === 'function') {
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    }

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar POST.' });
    }

    const authResult = await checkAuth(req);
    if (!authResult || authResult.status !== 200) {
      return res.status(authResult?.status || 401).json({
        ok: false,
        error: authResult?.error || 'No autorizado para enviar estancias a Check-in Rural.'
      });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({ ok: false, error: 'El cuerpo de la solicitud debe ser un objeto JSON válido.' });
    }

    const createStay = testDeps?.createStayInViajeros || createStayInViajeros;
    try {
      const result = await createStay(req.body, testDeps?.viajerosDeps);
      return res.status(result.alreadyExists ? 200 : 201).json({
        ok: true,
        created: result.created,
        alreadyExists: result.alreadyExists,
        bookingId: result.bookingId,
        referencia: result.referencia
      });
    } catch (err) {
      const msg = err?.message || 'Error interno al enviar la estancia a Check-in Rural.';
      const isClientError =
        msg.includes('Código de casa') ||
        msg.includes('fechas') ||
        msg.includes('titular') ||
        msg.includes('Datos de reserva');
      console.error('[auth/check?action=send-to-viajeros] Error:', msg);
      return res.status(isClientError ? 400 : 500).json({
        ok: false,
        error: isClientError ? msg : 'No se pudo registrar la estancia en Check-in Rural.'
      });
    }
  }

  // ---------------------------------------------------------------------------
  // CASO 1: VERIFICACIÓN GENERAL DE SESIÓN (GET /api/auth/check habitual)
  // ---------------------------------------------------------------------------
  if (!isKeyboxAction) {
    if (typeof res?.setHeader === 'function') {
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      res.setHeader('Cache-Control', 'no-store');
    }

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET.' });
    }

    const authResult = await checkAuth(req);
    if (!authResult || authResult.status !== 200) {
      return res.status(authResult?.status || 401).json({
        ok: false,
        error: authResult?.error || 'No autorizado.'
      });
    }

    return res.status(200).json({ ok: true, authorized: true });
  }

  // ---------------------------------------------------------------------------
  // CASO 2: GESTIÓN DE CÓDIGOS DE CAJAS DE SEGURIDAD (action=keybox)
  // ---------------------------------------------------------------------------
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

  // Verificación estricta de autenticación y autorización (2 cuentas en APP_ALLOWED_USER_IDS)
  const authResult = await checkAuth(req);
  if (!authResult || authResult.status !== 200) {
    return res.status(authResult?.status || 401).json({
      ok: false,
      error: authResult?.error || 'No autorizado para acceder a los códigos de seguridad.'
    });
  }

  // Obtención segura de la clave criptográfica AES-256 (64 hex)
  let keyBuffer;
  try {
    keyBuffer = getKey(testDeps?.encryptionKey);
  } catch (err) {
    console.error('[auth/check?action=keybox] Error de clave de cifrado:', err?.message);
    return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
  }

  // Operación GET para cajas
  if (req.method === 'GET') {
    let supabase;
    try {
      supabase = getSupabase();
    } catch (err) {
      console.error('[auth/check?action=keybox] Error cliente Supabase en GET:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
    }

    try {
      const { data, error } = await supabase
        .from('keybox_codes')
        .select('house_id, encrypted_code, updated_at')
        .in('house_id', ['gredos', 'valles']);

      if (error) {
        console.error('[auth/check?action=keybox] Error al consultar códigos:', error?.message);
        return res.status(500).json({ ok: false, error: 'No se pudieron cargar los códigos de las cajas de seguridad.' });
      }

      const codes = { gredos: '', valles: '' };
      const updated_at = { gredos: null, valles: null };

      if (Array.isArray(data)) {
        for (const row of data) {
          if (row.house_id === 'gredos' || row.house_id === 'valles') {
            updated_at[row.house_id] = row.updated_at || null;
            if (row.encrypted_code) {
              try {
                codes[row.house_id] = decryptKeyboxCode(row.encrypted_code, keyBuffer);
              } catch (decErr) {
                console.error('[auth/check?action=keybox] Error descifrando código para ' + row.house_id + ':', decErr?.message);
                codes[row.house_id] = '';
              }
            }
          }
        }
      }

      return res.status(200).json({ ok: true, codes, updated_at });
    } catch (err) {
      console.error('[auth/check?action=keybox] Error inesperado en GET:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al consultar los códigos.' });
    }
  }

  // Operación PATCH para cajas
  if (req.method === 'PATCH') {
    const body = req.body;
    if (!isPlainObject(body)) {
      return res.status(400).json({ ok: false, error: 'El cuerpo de la solicitud debe ser un objeto JSON válido.' });
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_PATCH_FIELDS.has(key)) {
        return res.status(400).json({ ok: false, error: 'Campo no permitido en la solicitud: "' + key + '".' });
      }
    }

    const { house_id, code } = body;
    if (!house_id || !VALID_HOUSES.has(house_id)) {
      return res.status(400).json({ ok: false, error: 'El campo "house_id" es obligatorio y debe ser "gredos" o "valles".' });
    }

    const validation = validateKeyboxCode(code);
    if (!validation.valid) {
      return res.status(400).json({ ok: false, error: validation.error });
    }

    let encrypted_code;
    try {
      encrypted_code = encryptKeyboxCode(code, keyBuffer);
    } catch (encErr) {
      console.error('[auth/check?action=keybox] Error al cifrar código:', encErr?.message);
      return res.status(500).json({ ok: false, error: 'Error al procesar el cifrado del código.' });
    }

    let supabase;
    try {
      supabase = getSupabase();
    } catch (err) {
      console.error('[auth/check?action=keybox] Error cliente Supabase en PATCH:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
    }

    try {
      const nowIso = new Date().toISOString();
      const userId = authResult.user?.id || null;

      const { data, error } = await supabase
        .from('keybox_codes')
        .upsert(
          {
            house_id,
            encrypted_code,
            updated_at: nowIso,
            updated_by: userId
          },
          { onConflict: 'house_id' }
        )
        .select('house_id, updated_at');

      if (error) {
        console.error('[auth/check?action=keybox] Error ejecutando UPSERT:', error?.message);
        return res.status(500).json({ ok: false, error: 'No se pudo guardar el código en la base de datos.' });
      }

      return res.status(200).json({
        ok: true,
        house_id,
        updated_at: data?.[0]?.updated_at || nowIso
      });
    } catch (err) {
      console.error('[auth/check?action=keybox] Error inesperado en PATCH:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al procesar la actualización del código.' });
    }
  }
}
