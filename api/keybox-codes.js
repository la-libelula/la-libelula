import { verifyGlobalAuth } from '../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../lib/server/supabaseAdmin.js';
import {
  getKeyboxEncryptionKey,
  encryptKeyboxCode,
  decryptKeyboxCode,
  CODE_REGEX
} from '../lib/server/keyboxCrypto.js';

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

  // 1. Verificación estricta de autenticación y autorización server-side
  const authResult = await checkAuth(req);
  if (!authResult || authResult.status !== 200) {
    return res.status(authResult?.status || 401).json({
      ok: false,
      error: authResult?.error || 'No autorizado para acceder a los códigos de seguridad.'
    });
  }

  // 2. Obtención segura de la clave criptográfica AES-256 (64 hex)
  let keyBuffer;
  try {
    keyBuffer = getKey(testDeps?.encryptionKey);
  } catch (err) {
    console.error('[keybox-codes] Error de clave de cifrado:', err?.message);
    return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
  }

  // 3. Operación GET: Devolver códigos descifrados para usuario autorizado
  if (req.method === 'GET') {
    let supabase;
    try {
      supabase = getSupabase();
    } catch (err) {
      console.error('[keybox-codes] Error inicializando cliente Supabase en GET:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
    }

    try {
      const { data, error } = await supabase
        .from('keybox_codes')
        .select('house_id, encrypted_code, updated_at')
        .in('house_id', ['gredos', 'valles']);

      if (error) {
        console.error('[keybox-codes] Error al consultar códigos:', error?.message);
        return res.status(500).json({ ok: false, error: 'No se pudieron cargar los códigos de las cajas de seguridad.' });
      }

      const codes = {
        gredos: '',
        valles: ''
      };
      const updated_at = {
        gredos: null,
        valles: null
      };

      if (Array.isArray(data)) {
        for (const row of data) {
          if (row.house_id === 'gredos' || row.house_id === 'valles') {
            updated_at[row.house_id] = row.updated_at || null;
            if (row.encrypted_code) {
              try {
                codes[row.house_id] = decryptKeyboxCode(row.encrypted_code, keyBuffer);
              } catch (decErr) {
                console.error('[keybox-codes] Error descifrando código para ' + row.house_id + ':', decErr?.message);
                codes[row.house_id] = '';
              }
            }
          }
        }
      }

      return res.status(200).json({
        ok: true,
        codes,
        updated_at
      });
    } catch (err) {
      console.error('[keybox-codes] Error inesperado en GET:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al consultar los códigos.' });
    }
  }

  // 4. Operación PATCH: Cifrar y actualizar código de una casa específica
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
          error: 'Campo no permitido en la solicitud: "' + key + '".'
        });
      }
    }

    const { house_id, code } = body;

    // Validación de house_id
    if (!house_id || !VALID_HOUSES.has(house_id)) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "house_id" es obligatorio y debe ser "gredos" o "valles".'
      });
    }

    // Validación de formato de código (exactamente 4 caracteres [0-9*#])
    const validation = validateKeyboxCode(code);
    if (!validation.valid) {
      return res.status(400).json({
        ok: false,
        error: validation.error
      });
    }

    // Cifrar código antes de persistir
    let encrypted_code;
    try {
      encrypted_code = encryptKeyboxCode(code, keyBuffer);
    } catch (encErr) {
      console.error('[keybox-codes] Error al cifrar código:', encErr?.message);
      return res.status(500).json({ ok: false, error: 'Error al procesar el cifrado del código.' });
    }

    let supabase;
    try {
      supabase = getSupabase();
    } catch (err) {
      console.error('[keybox-codes] Error inicializando cliente Supabase en PATCH:', err?.message);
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
        console.error('[keybox-codes] Error ejecutando UPSERT en keybox_codes:', error?.message);
        return res.status(500).json({ ok: false, error: 'No se pudo guardar el código en la base de datos.' });
      }

      return res.status(200).json({
        ok: true,
        house_id,
        updated_at: data?.[0]?.updated_at || nowIso
      });
    } catch (err) {
      console.error('[keybox-codes] Error inesperado en PATCH:', err?.message);
      return res.status(500).json({ ok: false, error: 'Error interno al procesar la actualización del código.' });
    }
  }
}
