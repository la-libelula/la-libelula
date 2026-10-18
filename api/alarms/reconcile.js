import { verifyGlobalAuth } from '../../lib/server/globalAuth.js';
import { getSupabaseBackendClient } from '../../lib/server/supabaseAdmin.js';
import { executeReconciliation } from '../../lib/server/alarmReconciliation.js';

const VALID_HOUSES = new Set(['gredos', 'valles']);

export default async function handler(req, res, testDeps = {}) {
  const checkAuth = testDeps?.verifyGlobalAuth || verifyGlobalAuth;
  const getSupabase = testDeps?.getSupabaseBackendClient || getSupabaseBackendClient;
  const runReconcile = testDeps?.executeReconciliation || executeReconciliation;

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
      error: authResult?.error || 'No autorizado para ejecutar la reconciliación de alarmas.'
    });
  }

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    console.error('[alarms/reconcile] Error inicializando cliente Supabase:', err?.message);
    return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
  }

  try {
    let houseId = null;
    if (req.body && typeof req.body === 'object') {
      if (req.body.house_id) {
        if (!VALID_HOUSES.has(req.body.house_id)) {
          return res.status(400).json({
            ok: false,
            error: 'house_id inválido. Debe ser "gredos" o "valles".'
          });
        }
        houseId = req.body.house_id;
      }
    }

    const now = new Date();
    const result = await runReconcile({
      supabase,
      houseId,
      now
    });

    return res.status(200).json({
      ok: true,
      timezone: 'Europe/Madrid',
      executed_at: now.toISOString(),
      summary: {
        created_requested: result.summary.toCreate,
        created_count: result.summary.createdCount,
        reactivated_requested: result.summary.toReactivate || 0,
        reactivated_count: result.summary.reactivatedCount || 0,
        obsoleted_requested: result.summary.toObsolete,
        obsoleted_count: result.summary.obsoletedCount,
        unchanged: result.summary.unchanged,
        skipped_past: result.summary.skippedPast,
        conflicts: result.summary.conflicts,
        diagnostics: result.summary.diagnostics
      },
      details: result.details
    });
  } catch (err) {
    console.error('[alarms/reconcile] Error ejecutando reconciliación:', err?.message);
    return res.status(500).json({
      ok: false,
      error: `Error al ejecutar la reconciliación en la base de datos: ${err?.message || 'Error desconocido'}`
    });
  }
}
