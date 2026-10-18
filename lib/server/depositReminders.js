import { defaultTelegramTransport } from './alarmSender.js';

export const REQUIRED_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas exactas
export const RETRY_BACKOFF_MS = 15 * 60 * 1000; // 15 minutos entre reintentos
export const MAX_ATTEMPTS = 3;
export const DEFAULT_TELEGRAM_TIMEOUT_MS = 3500; // Timeout estricto de 3.5s para no superar el límite de 10s de Vercel Hobby
export const MAX_REMINDERS_PER_RUN = 1; // Máximo 1 por ciclo de cron (5 min) para evitar acumulación de retardos
export const MAX_EXECUTION_BUDGET_MS = 4000; // Presupuesto máximo seguro: deja 6.0s de margen para Telegram (3.5s) y DB en Vercel Hobby (10s)

/**
 * Valida y parsea una fecha de activación ISO.
 * Devuelve un objeto Date válido o null si es ausente/inválida.
 */
export function parseActivationDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  const time = d.getTime();
  if (isNaN(time)) return null;
  return d;
}

/**
 * Determina si una reserva corresponde a una reserva web estándar con anticipo de 50 €.
 * Excluye explícitamente tarifas no reembolsables ([AHORRO]) y canales ajenos a 'web'.
 */
export function isStandardWebDepositBooking(booking) {
  if (!booking || typeof booking !== 'object') return false;
  if (booking.channel_id !== 'web') return false;
  if (Number(booking.deposit) !== 50) return false;
  const guestName = String(booking.guest_name || '');
  if (guestName.includes('[AHORRO]')) return false;
  return true;
}

/**
 * Da formato en español al mensaje de recordatorio de Telegram para los propietarios.
 */
export function formatDepositReminderMessage(booking) {
  const houseName = booking.house_id === 'valles' ? 'La Libélula de Valles' : 'La Libélula de Gredos';
  
  const rawGuest = String(booking.guest_name || '').trim();
  
  let phone = '';
  const phoneMatch = rawGuest.match(/\(Tel:\s*([^)]+)\)/i);
  if (phoneMatch) {
    phone = phoneMatch[1].trim();
  }

  const cleanName = rawGuest
    .replace(/\(Tel:[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/gi, '')
    .trim() || 'Huésped';

  let formattedCheckIn = booking.check_in || '';
  if (booking.check_in && booking.check_in.includes('-')) {
    const [y, m, d] = booking.check_in.split('-');
    formattedCheckIn = `${d}/${m}/${y}`;
  }

  const phoneLine = phone ? `\n📞 Teléfono: ${phone}` : '';

  return `🔔 RECORDATORIO BIZUM — 24 HORAS

🏠 Casa: ${houseName}
👤 Huésped: ${cleanName}${phoneLine}
📅 Entrada: ${formattedCheckIn}
💰 Anticipo: 50 €

Han transcurrido 24 horas desde la solicitud de la reserva. Por favor, comprueba si se ha recibido el Bizum de 50 €.`;
}

/**
 * Evalúa reservas y recordatorios de forma pura y determinista para testing y ejecución.
 * Aplica políticas estrictas para evitar duplicados:
 * - NO reintenta automáticamente registros en 'pending'.
 * - NO reintenta registros en 'uncertain' (entregas con duda).
 * - Exige fecha de activación válida sin fallback en el pasado.
 */
export function evaluateDepositReminders({
  now = new Date(),
  bookings = [],
  existingReminders = [],
  activationDate = process.env.DEPOSIT_REMINDER_ACTIVATION_DATE
} = {}) {
  const parsedActivation = parseActivationDate(activationDate);
  if (!parsedActivation) {
    return {
      ok: true,
      skipped: true,
      reason: 'DEPOSIT_REMINDER_ACTIVATION_DATE missing or invalid',
      eligible: [],
      skipped_not_standard: [],
      skipped_before_activation: [],
      skipped_too_recent: [],
      skipped_already_sent: [],
      skipped_pending: [],
      skipped_uncertain: [],
      skipped_retry_wait: [],
      skipped_max_attempts: [],
      candidates_to_process: []
    };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const activationMs = parsedActivation.getTime();

  const reminderMap = new Map();
  for (const rem of existingReminders) {
    reminderMap.set(rem.booking_id, rem);
  }

  const result = {
    ok: true,
    eligible: [],
    skipped_not_standard: [],
    skipped_before_activation: [],
    skipped_too_recent: [],
    skipped_already_sent: [],
    skipped_pending: [],
    skipped_uncertain: [],
    skipped_retry_wait: [],
    skipped_max_attempts: [],
    candidates_to_process: []
  };

  for (const booking of bookings) {
    if (!isStandardWebDepositBooking(booking)) {
      result.skipped_not_standard.push(booking.id);
      continue;
    }

    const createdMs = new Date(booking.created_at).getTime();
    if (isNaN(createdMs)) {
      result.skipped_not_standard.push(booking.id);
      continue;
    }

    // Regla: No enviar por reservas anteriores a la fecha de activación exigida
    if (createdMs < activationMs) {
      result.skipped_before_activation.push(booking.id);
      continue;
    }

    // Regla: Cómputo de 24 horas usando created_at (no check_in)
    const ageMs = nowMs - createdMs;
    if (ageMs < REQUIRED_AGE_MS) {
      result.skipped_too_recent.push(booking.id);
      continue;
    }

    result.eligible.push(booking.id);

    const existing = reminderMap.get(booking.id);
    if (existing) {
      // 1. Ya enviado
      if (existing.status === 'sent') {
        result.skipped_already_sent.push(booking.id);
        continue;
      }

      // 2. Estado pending: NO reintentar automáticamente (evitar duplicados si hubo entrega)
      if (existing.status === 'pending') {
        result.skipped_pending.push(booking.id);
        continue;
      }

      // 3. Estado uncertain: Hubo incertidumbre en la entrega (timeout), priorizar evitar duplicados
      if (existing.status === 'uncertain') {
        result.skipped_uncertain.push(booking.id);
        continue;
      }

      // 4. Límite de reintentos agotado
      if (existing.attempts >= MAX_ATTEMPTS) {
        result.skipped_max_attempts.push(booking.id);
        continue;
      }

      // 5. Backoff temporal para reintentos en estado 'failed'
      const lastAttemptMs = existing.last_attempt_at ? new Date(existing.last_attempt_at).getTime() : 0;
      if (nowMs - lastAttemptMs < RETRY_BACKOFF_MS) {
        result.skipped_retry_wait.push(booking.id);
        continue;
      }

      // Reintento controlado de fallo confirmado
      result.candidates_to_process.push({
        booking,
        existingReminder: existing,
        isRetry: true
      });
    } else {
      // Nuevo envío candidato
      result.candidates_to_process.push({
        booking,
        existingReminder: null,
        isRetry: false
      });
    }
  }

  return result;
}

/**
 * Ejecutor principal integrado con Supabase y Telegram Transport.
 * Incorpora timeout estricto de 5s, cancelación por AbortSignal y política anti-duplicados.
 */
export async function processDepositReminders({
  supabase,
  sendTelegram = defaultTelegramTransport,
  now = new Date(),
  activationDate = process.env.DEPOSIT_REMINDER_ACTIVATION_DATE,
  timeoutMs = DEFAULT_TELEGRAM_TIMEOUT_MS,
  maxPerRun = MAX_REMINDERS_PER_RUN,
  startTime = Date.now(),
  maxBudgetMs = MAX_EXECUTION_BUDGET_MS,
  dryRun = false
} = {}) {
  if (!supabase) {
    return { ok: false, error: 'Supabase client missing' };
  }

  // 1. Verificación obligatoria de la variable de activación (sin fallback en el pasado)
  const parsedActivation = parseActivationDate(activationDate);
  if (!parsedActivation) {
    console.warn('[deposit-reminders] DEPOSIT_REMINDER_ACTIVATION_DATE no configurada o inválida. Omitiendo recordatorios.');
    return {
      ok: true,
      skipped: true,
      reason: 'DEPOSIT_REMINDER_ACTIVATION_DATE no configurada o inválida',
      processed: 0,
      sent: 0
    };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const activationMs = parsedActivation.getTime();
  const threshold24hIso = new Date(nowMs - REQUIRED_AGE_MS).toISOString();
  const activationIso = new Date(activationMs).toISOString();

  // Guardia de presupuesto dinámico previa: si las alarmas ya consumieron > 4.0s, no consultar BD
  const initialElapsedMs = Date.now() - startTime;
  if (initialElapsedMs > maxBudgetMs) {
    console.warn(`[deposit-reminders] Presupuesto de tiempo excedido antes de iniciar (${initialElapsedMs}ms > ${maxBudgetMs}ms). Pospuesto al siguiente ciclo.`);
    return {
      ok: true,
      skipped: true,
      reason: `Execution budget exceeded before queries (${initialElapsedMs}ms > ${maxBudgetMs}ms)`,
      processed: 0,
      sent: 0
    };
  }

  // 2. Consultar reservas web estándar en la ventana de elegibilidad
  // Excluye canceladas nativamente (eliminadas físicamente de bookings)
  const { data: candidateBookings, error: bookingsErr } = await supabase
    .from('bookings')
    .select('id, house_id, guest_name, check_in, check_out, deposit, total_amount, channel_id, created_at')
    .eq('channel_id', 'web')
    .eq('deposit', 50)
    .gte('created_at', activationIso)
    .lte('created_at', threshold24hIso)
    .order('created_at', { ascending: true })
    .limit(10);

  if (bookingsErr) {
    console.error('[deposit-reminders] Error al consultar reservas candidatas:', bookingsErr.message);
    return { ok: false, error: `Error fetching bookings: ${bookingsErr.message}` };
  }

  if (!candidateBookings || candidateBookings.length === 0) {
    return { ok: true, processed: 0, sent: 0, reason: 'No hay reservas elegibles pendientes' };
  }

  // 3. Consultar recordatorios existentes
  const bookingIds = candidateBookings.map(b => b.id);
  const { data: existingReminders, error: remindersErr } = await supabase
    .from('deposit_reminders')
    .select('booking_id, status, attempts, last_attempt_at, sent_at, error_reason')
    .in('booking_id', bookingIds);

  if (remindersErr) {
    if (remindersErr.code === '42P01' || remindersErr.message?.includes('deposit_reminders')) {
      console.warn('[deposit-reminders] Tabla public.deposit_reminders no existe todavía en Supabase. Omitiendo.');
      return { ok: true, skipped: true, reason: 'Tabla public.deposit_reminders no creada aún', processed: 0 };
    }
    console.error('[deposit-reminders] Error al consultar deposit_reminders:', remindersErr.message);
    return { ok: false, error: `Error fetching deposit_reminders: ${remindersErr.message}` };
  }

  // 4. Evaluar candidatos con reglas anti-duplicados
  const evaluation = evaluateDepositReminders({
    now,
    bookings: candidateBookings,
    existingReminders: existingReminders || [],
    activationDate
  });

  const allCandidates = evaluation.candidates_to_process;
  if (allCandidates.length === 0) {
    return {
      ok: true,
      processed: 0,
      sent: 0,
      evaluation_summary: {
        eligible: evaluation.eligible.length,
        already_sent: evaluation.skipped_already_sent.length,
        pending_locked: evaluation.skipped_pending.length,
        uncertain_skipped: evaluation.skipped_uncertain.length,
        retry_wait: evaluation.skipped_retry_wait.length,
        max_attempts: evaluation.skipped_max_attempts.length
      }
    };
  }

  // Comprobar presupuesto de tiempo restante antes de bloquear y despachar a Telegram
  const elapsedMs = Date.now() - startTime;
  if (elapsedMs > (maxBudgetMs + 500)) {
    console.warn(`[deposit-reminders] Presupuesto de tiempo alcanzado tras consultas (${elapsedMs}ms). Pospuesto al siguiente ciclo.`);
    return {
      ok: true,
      skipped: true,
      reason: `Execution budget exceeded before dispatch (${elapsedMs}ms > ${maxBudgetMs + 500}ms)`,
      processed: 0,
      sent: 0
    };
  }

  // Acotar a 1 recordatorio por ciclo para garantizar ejecución segura en Vercel Hobby
  const candidates = allCandidates.slice(0, maxPerRun);

  let sentCount = 0;
  let failCount = 0;
  let uncertainCount = 0;
  const dispatchDetails = [];

  for (const item of candidates) {
    const booking = item.booking;
    const existing = item.existingReminder;
    const currentAttempts = existing ? (existing.attempts + 1) : 1;
    const attemptTimeIso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();

    if (dryRun) {
      dispatchDetails.push({ booking_id: booking.id, dryRun: true, status: 'simulated' });
      continue;
    }

    // Paso A: Bloqueo atómico inicial en estado 'pending'
    if (!existing) {
      const { error: insertErr } = await supabase
        .from('deposit_reminders')
        .insert([{
          booking_id: booking.id,
          house_id: booking.house_id,
          guest_name: booking.guest_name,
          check_in: booking.check_in,
          deposit_amount: booking.deposit,
          booking_created_at: booking.created_at,
          status: 'pending',
          attempts: 1,
          last_attempt_at: attemptTimeIso
        }]);

      if (insertErr) {
        console.warn(`[deposit-reminders] Inserción duplicada bloqueada para reserva ${booking.id}:`, insertErr.message);
        continue;
      }
    } else {
      const { error: updatePendingErr } = await supabase
        .from('deposit_reminders')
        .update({
          status: 'pending',
          attempts: currentAttempts,
          last_attempt_at: attemptTimeIso
        })
        .eq('booking_id', booking.id);

      if (updatePendingErr) {
        console.warn(`[deposit-reminders] Fallo al actualizar pending para reserva ${booking.id}:`, updatePendingErr.message);
        continue;
      }
    }

    // Paso B: Enviar Telegram con AbortController (timeout estricto 5s)
    const message = formatDepositReminderMessage(booking);
    const abortController = new AbortController();
    const timerId = setTimeout(() => abortController.abort(), timeoutMs);

    let tgRes;
    try {
      tgRes = await sendTelegram(message, abortController.signal);
    } catch (e) {
      if (e?.name === 'AbortError') {
        tgRes = { status: 'uncertain', errorReason: `Telegram request timed out (${timeoutMs}ms limit)` };
      } else {
        tgRes = { status: 'uncertain', errorReason: e?.message || 'Unexpected transport exception' };
      }
    } finally {
      clearTimeout(timerId);
    }

    // Paso C: Registrar resultado definitivo en la base de datos
    if (tgRes && tgRes.status === 'success') {
      let updateSentErr = null;
      // Reintento local inmediato en memoria de la confirmación
      for (let attempt = 0; attempt < 3; attempt++) {
        const { error: uErr } = await supabase
          .from('deposit_reminders')
          .update({
            status: 'sent',
            sent_at: attemptTimeIso,
            error_reason: null,
            updated_at: attemptTimeIso
          })
          .eq('booking_id', booking.id);

        if (!uErr) {
          updateSentErr = null;
          break;
        }
        updateSentErr = uErr;
      }

      if (updateSentErr) {
        console.error(`[deposit-reminders] CRÍTICO: Mensaje entregado pero fallo al guardar sent para ${booking.id}:`, updateSentErr.message);
      }

      sentCount++;
      dispatchDetails.push({ booking_id: booking.id, status: 'sent' });
    } else if (tgRes && tgRes.status === 'uncertain') {
      // Estado 'uncertain': timeout o duda de entrega. No reintentar automáticamente.
      const reason = tgRes.errorReason || 'Uncertain delivery';
      await supabase
        .from('deposit_reminders')
        .update({
          status: 'uncertain',
          error_reason: reason,
          updated_at: attemptTimeIso
        })
        .eq('booking_id', booking.id);

      uncertainCount++;
      dispatchDetails.push({ booking_id: booking.id, status: 'uncertain', error: reason });
    } else {
      // Estado 'failed': fallo confirmado antes de entrega
      const reason = tgRes?.errorReason || 'Telegram delivery failed';
      await supabase
        .from('deposit_reminders')
        .update({
          status: 'failed',
          error_reason: reason,
          updated_at: attemptTimeIso
        })
        .eq('booking_id', booking.id);

      failCount++;
      dispatchDetails.push({ booking_id: booking.id, status: 'failed', error: reason });
    }
  }

  return {
    ok: true,
    processed: candidates.length,
    sent: sentCount,
    failed: failCount,
    uncertain: uncertainCount,
    details: dispatchDetails
  };
}
