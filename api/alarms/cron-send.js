import { verifyCronAuth } from '../../lib/server/cronAuth.js';
import { getSupabaseBackendClient } from '../../lib/server/supabaseAdmin.js';
import { processNextAlarmGroup } from '../../lib/server/alarmSender.js';
import { executeReconciliation } from '../../lib/server/alarmReconciliation.js';
import { processDepositReminders } from '../../lib/server/depositReminders.js';

export function createCronSendHandler({
  getSupabaseClient = getSupabaseBackendClient,
  processNext = processNextAlarmGroup,
  runReconciliation = executeReconciliation,
  runDepositReminders = processDepositReminders,
  reconcileHorizonDays = 365
} = {}) {
  return async function handler(req, res) {
    const handlerStartTime = Date.now();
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

    // 2. Procesamiento del siguiente grupo de avisos vencidos de alarmas físicas
    let sendResult = null;
    let alarmError = null;
    try {
      sendResult = await processNext({ supabase });
    } catch (err) {
      console.error('[cron-send] Unexpected alarm execution error:', err?.message || 'Execution failed');
      alarmError = 'Internal Server Error';
    }

    // 3. Procesamiento aislado de recordatorios de anticipo Bizum (24 horas)
    let depositRemindersSummary = null;
    let depositRemindersWarning = null;
    try {
      const remResult = await runDepositReminders({ supabase, startTime: handlerStartTime });
      depositRemindersSummary = remResult || null;
    } catch (remErr) {
      depositRemindersWarning = `Recordatorios Bizum omitidos por error: ${remErr?.message || 'Error desconocido'}`;
      console.warn('[cron-send]', depositRemindersWarning);
    }

    if (alarmError && !sendResult) {
      return res.status(500).json({
        ok: false,
        error: alarmError,
        deposit_reminders: depositRemindersSummary,
        warning: depositRemindersWarning || undefined
      });
    }

    const combinedWarnings = [reconciliationWarning, depositRemindersWarning].filter(Boolean).join(' | ');

    return res.status(200).json({
      ...sendResult,
      auto_reconciliation: reconciliationSummary,
      deposit_reminders: depositRemindersSummary,
      warning: combinedWarnings || undefined
    });
  };
}

export default createCronSendHandler();
