import { defaultTelegramTransport } from './alarmSender.js';

export const DEPOSIT_REMINDER_ACTIVATION_FALLBACK = '2026-10-18T18:00:00.000Z';
export const REQUIRED_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas exactas
export const RETRY_BACKOFF_MS = 15 * 60 * 1000; // 15 minutos entre reintentos
export const MAX_ATTEMPTS = 3;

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
  
  // Extraer teléfono si está presente: (Tel: 600000000)
  let phone = '';
  const phoneMatch = rawGuest.match(/\(Tel:\s*([^)]+)\)/i);
  if (phoneMatch) {
    phone = phoneMatch[1].trim();
  }

  // Nombre limpio sin metadatos
  const cleanName = rawGuest
    .replace(/\(Tel:[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/gi, '')
    .trim() || 'Huésped';

  // Formato de fecha de entrada DD/MM/AAAA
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
 */
export function evaluateDepositReminders({
  now = new Date(),
  bookings = [],
  existingReminders = [],
  activationDate = process.env.DEPOSIT_REMINDER_ACTIVATION_DATE || DEPOSIT_REMINDER_ACTIVATION_FALLBACK
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const activationMs = new Date(activationDate).getTime();

  const reminderMap = new Map();
  for (const rem of existingReminders) {
    reminderMap.set(rem.booking_id, rem);
  }

  const result = {
    eligible: [],
    skipped_not_standard: [],
    skipped_before_activation: [],
    skipped_too_recent: [],
    skipped_already_sent: [],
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

    // Regla 7: No enviar por reservas anteriores a la activación
    if (createdMs < activationMs) {
      result.skipped_before_activation.push(booking.id);
      continue;
    }

    // Regla 5: Debe haber transcurrido al menos 24 horas desde created_at
    const ageMs = nowMs - createdMs;
    if (ageMs < REQUIRED_AGE_MS) {
      result.skipped_too_recent.push(booking.id);
      continue;
    }

    result.eligible.push(booking.id);

    // Comprobar estado en tabla persistente
    const existing = reminderMap.get(booking.id);
    if (existing) {
      if (existing.status === 'sent') {
        result.skipped_already_sent.push(booking.id);
        continue;
      }

      if (existing.attempts >= MAX_ATTEMPTS) {
        result.skipped_max_attempts.push(booking.id);
        continue;
      }

      const lastAttemptMs = existing.last_attempt_at ? new Date(existing.last_attempt_at).getTime() : 0;
      if (nowMs - lastAttemptMs < RETRY_BACKOFF_MS) {
        result.skipped_retry_wait.push(booking.id);
        continue;
      }

      result.candidates_to_process.push({
        booking,
        existingReminder: existing,
        isRetry: true
      });
    } else {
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
 */
export async function processDepositReminders({
  supabase,
  sendTelegram = defaultTelegramTransport,
  now = new Date(),
  activationDate = process.env.DEPOSIT_REMINDER_ACTIVATION_DATE || DEPOSIT_REMINDER_ACTIVATION_FALLBACK,
  dryRun = false
} = {}) {
  if (!supabase) {
    return { ok: false, error: 'Supabase client missing' };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const activationMs = new Date(activationDate).getTime();
  const threshold24hIso = new Date(nowMs - REQUIRED_AGE_MS).toISOString();
  const activationIso = new Date(activationMs).toISOString();

  // 1. Consultar reservas web estándar candidatas en la ventana de elegibilidad
  // Excluye canceladas nativamente (las canceladas se eliminan físicamente de bookings)
  const { data: candidateBookings, error: bookingsErr } = await supabase
    .from('bookings')
    .select('id, house_id, guest_name, check_in, check_out, deposit, total_amount, channel_id, created_at')
    .eq('channel_id', 'web')
    .eq('deposit', 50)
    .gte('created_at', activationIso)
    .lte('created_at', threshold24hIso)
    .order('created_at', { ascending: true })
    .limit(20);

  if (bookingsErr) {
    console.error('[deposit-reminders] Error fetching candidate bookings:', bookingsErr.message);
    return { ok: false, error: `Error fetching bookings: ${bookingsErr.message}` };
  }

  if (!candidateBookings || candidateBookings.length === 0) {
    return { ok: true, processed: 0, sent: 0, reason: 'No eligible bookings pending reminder' };
  }

  // 2. Consultar recordatorios existentes para estas reservas
  const bookingIds = candidateBookings.map(b => b.id);
  const { data: existingReminders, error: remindersErr } = await supabase
    .from('deposit_reminders')
    .select('booking_id, status, attempts, last_attempt_at, sent_at, error_reason')
    .in('booking_id', bookingIds);

  if (remindersErr) {
    // Si la tabla no existe aún en la base de datos (PostgreSQL 42P01), fail-safe suave
    if (remindersErr.code === '42P01' || remindersErr.message?.includes('deposit_reminders')) {
      console.warn('[deposit-reminders] Table public.deposit_reminders does not exist yet. Skipping gracefully.');
      return { ok: true, skipped: true, reason: 'Table public.deposit_reminders not created yet', processed: 0 };
    }
    console.error('[deposit-reminders] Error fetching existing reminders:', remindersErr.message);
    return { ok: false, error: `Error fetching deposit_reminders: ${remindersErr.message}` };
  }

  // 3. Evaluar candidatos
  const evaluation = evaluateDepositReminders({
    now,
    bookings: candidateBookings,
    existingReminders: existingReminders || [],
    activationDate
  });

  const candidates = evaluation.candidates_to_process;
  if (candidates.length === 0) {
    return {
      ok: true,
      processed: 0,
      sent: 0,
      evaluation_summary: {
        eligible: evaluation.eligible.length,
        already_sent: evaluation.skipped_already_sent.length,
        retry_wait: evaluation.skipped_retry_wait.length,
        max_attempts: evaluation.skipped_max_attempts.length
      }
    };
  }

  let sentCount = 0;
  let failCount = 0;
  const dispatchDetails = [];

  // 4. Procesar candidatos con control estricto de concurrencia e idempotencia
  for (const item of candidates) {
    const booking = item.booking;
    const existing = item.existingReminder;
    const currentAttempts = existing ? (existing.attempts + 1) : 1;
    const attemptTimeIso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();

    if (dryRun) {
      dispatchDetails.push({ booking_id: booking.id, dryRun: true, status: 'simulated' });
      continue;
    }

    // Paso A: Bloqueo atómico o inserción en estado 'pending'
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
        // Conflicto de clave primaria: otro proceso ya lo tomó concurrentemente
        console.warn(`[deposit-reminders] Duplicate insert blocked for booking ${booking.id}:`, insertErr.message);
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
        console.warn(`[deposit-reminders] Failed to update pending status for booking ${booking.id}:`, updatePendingErr.message);
        continue;
      }
    }

    // Paso B: Formatear y despachar mensaje por Telegram
    const message = formatDepositReminderMessage(booking);
    let tgRes;
    try {
      tgRes = await sendTelegram(message);
    } catch (e) {
      tgRes = { status: 'failure', errorReason: e?.message || 'Unexpected transport exception' };
    }

    // Paso C: Registrar resultado definitivo en la tabla persistente
    if (tgRes && tgRes.status === 'success') {
      await supabase
        .from('deposit_reminders')
        .update({
          status: 'sent',
          sent_at: attemptTimeIso,
          error_reason: null,
          updated_at: attemptTimeIso
        })
        .eq('booking_id', booking.id);

      sentCount++;
      dispatchDetails.push({ booking_id: booking.id, status: 'sent' });
    } else {
      const errorReason = tgRes?.errorReason || 'Telegram delivery failed';
      await supabase
        .from('deposit_reminders')
        .update({
          status: 'failed',
          error_reason: errorReason,
          updated_at: attemptTimeIso
        })
        .eq('booking_id', booking.id);

      failCount++;
      dispatchDetails.push({ booking_id: booking.id, status: 'failed', error: errorReason });
    }
  }

  return {
    ok: true,
    processed: candidates.length,
    sent: sentCount,
    failed: failCount,
    details: dispatchDetails
  };
}
