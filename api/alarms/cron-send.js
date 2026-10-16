import { verifyCronAuth } from '../../lib/server/cronAuth.js';
import { getSupabaseBackendClient } from '../../lib/server/supabaseAdmin.js';
import { processNextAlarmGroup } from '../../lib/server/alarmSender.js';
import { executeReconciliation } from '../../lib/server/alarmReconciliation.js';

export function createCronSendHandler({
  getSupabaseClient = getSupabaseBackendClient,
  processNext = processNextAlarmGroup,
  runReconciliation = executeReconciliation,
  reconcileHorizonDays = 365
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'GET') {
      return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET.' });
    }

    const authResult = verifyCronAuth(req);
    if (authResult.status !== 200) {
      return res.status(authResult.status).json({ ok: false, error: authResult.error });
    }

    let supabase;
    try {
      supabase = getSupabaseClient();
    } catch (err) {
      console.error('[cron-send] Initialization error:', err?.message || 'Initialization failed');
      return res.status(500).json({ ok: false, error: 'Configuración incompleta en el servidor.' });
    }

    // 1. Reconciliación automática previa (Fail-Safe) con horizonte de 365 días
    let reconciliationSummary = null;
    let reconciliationWarning = null;
    try {
      const recResult = await runReconciliation({
        supabase,
        houseId: null,
        daysAhead: reconcileHorizonDays
      });
      reconciliationSummary = recResult?.summary || null;
    } catch (recErr) {
      reconciliationWarning = `Reconciliación previa omitida por error: ${recErr?.message || 'Error desconocido'}`;
      console.warn('[cron-send]', reconciliationWarning);
    }

    // 2. Procesamiento del siguiente grupo de avisos vencidos
    try {
      const sendResult = await processNext({ supabase });
      return res.status(200).json({
        ...sendResult,
        auto_reconciliation: reconciliationSummary,
        warning: reconciliationWarning || undefined
      });
    } catch (err) {
      console.error('[cron-send] Unexpected execution error:', err?.message || 'Execution failed');
      return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
  };
}

export default createCronSendHandler();
