import { calculateExpectedAlarm, getMadridDateString } from './alarmSchedule.js';

function getEpoch(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  const time = d.getTime();
  return isNaN(time) ? null : time;
}

export function calculateReconciliation({
  bookingsData,
  settingsData,
  activeLogs,
  historicalLogs,
  allValidBookingIds,
  now
}) {
  const allLogs = [...activeLogs, ...historicalLogs];
  const toCreate = [];
  const toObsolete = [];
  const unchanged = [];
  const skippedPast = [];
  const conflicts = [];
  const diagnostics = [];

  const getLogKey = (l) => {
    const ep = getEpoch(l.scheduled_for);
    return `${l.booking_id}_${l.alarm_type}_${ep}`;
  };
  const getFuncKey = (bId, aType) => `${bId}_${aType}`;

  for (const booking of bookingsData) {
    if (booking.house_id !== 'gredos' && booking.house_id !== 'valles') {
      diagnostics.push({ booking_id: booking.id, house_id: booking.house_id, alarm_type: 'ALL', reason: 'unsupported_house' });
      continue;
    }

    const houseSettings = settingsData.filter(s => s.house_id === booking.house_id);

    for (const setting of houseSettings) {
      const funcKey = getFuncKey(booking.id, setting.alarm_type);
      const relatedLogs = allLogs.filter(l => l.booking_id === booking.id && l.alarm_type === setting.alarm_type);
      const hasSent = relatedLogs.some(l => l.status === 'sent');

      if (!setting.is_enabled) {
        relatedLogs.filter(l => l.status === 'pending' || l.status === 'failed').forEach(l => {
          toObsolete.push({ log_id: l.id, booking_id: l.booking_id, house_id: l.house_id, alarm_type: l.alarm_type, scheduled_for: l.scheduled_for, status: l.status, reason: 'setting_disabled' });
        });
        continue;
      }

      const calc = calculateExpectedAlarm(booking.check_in, setting.days_before, setting.alarm_time);
      if (calc.error) {
        diagnostics.push({ booking_id: booking.id, house_id: booking.house_id, alarm_type: setting.alarm_type, reason: calc.error });
        continue;
      }

      const expectedEpoch = getEpoch(calc.scheduled_for);
      if (expectedEpoch === null) {
        diagnostics.push({ booking_id: booking.id, house_id: booking.house_id, alarm_type: setting.alarm_type, reason: 'invalid_expected_timestamp' });
        continue;
      }

      const expectedScheduledKey = `${booking.id}_${setting.alarm_type}_${expectedEpoch}`;

      relatedLogs.filter(l => l.status === 'pending' || l.status === 'failed').forEach(l => {
        if (l.house_id !== booking.house_id) {
          toObsolete.push({ log_id: l.id, booking_id: l.booking_id, house_id: l.house_id, alarm_type: l.alarm_type, scheduled_for: l.scheduled_for, status: l.status, reason: 'house_mismatch' });
        } else {
          const logEpoch = getEpoch(l.scheduled_for);
          if (logEpoch === null) {
            diagnostics.push({ booking_id: l.booking_id, house_id: l.house_id, alarm_type: l.alarm_type, reason: 'invalid_db_timestamp' });
          } else if (logEpoch !== expectedEpoch || hasSent) {
            const reason = hasSent ? 'already_sent_functional_task' : 'schedule_changed';
            toObsolete.push({ log_id: l.id, booking_id: l.booking_id, house_id: l.house_id, alarm_type: l.alarm_type, scheduled_for: l.scheduled_for, status: l.status, reason });
          }
        }
      });

      if (!hasSent) {
        const exactMatchLog = relatedLogs.find(l => getLogKey(l) === expectedScheduledKey && l.house_id === booking.house_id);

        if (exactMatchLog) {
          if (exactMatchLog.status === 'pending' || exactMatchLog.status === 'failed') {
            unchanged.push({ booking_id: exactMatchLog.booking_id, house_id: exactMatchLog.house_id, alarm_type: exactMatchLog.alarm_type, scheduled_for: exactMatchLog.scheduled_for, status: exactMatchLog.status, reason: 'expected_match' });
          } else if (exactMatchLog.status === 'obsolete') {
            conflicts.push({ booking_id: exactMatchLog.booking_id, house_id: exactMatchLog.house_id, alarm_type: exactMatchLog.alarm_type, scheduled_for: exactMatchLog.scheduled_for, reason: 'obsolete_exact_match' });
          }
        } else {
          // No need to getEpoch again, expectedEpoch is fine. For skips, compare with now.
          if (expectedEpoch <= now.getTime()) {
            skippedPast.push({
              booking_id: booking.id, house_id: booking.house_id, alarm_type: setting.alarm_type, check_in: booking.check_in, days_before: setting.days_before, alarm_time: calc.alarm_time_trimmed, scheduled_local: calc.scheduled_local, scheduled_for: calc.scheduled_for, reason: 'past_event_not_created'
            });
          } else {
            toCreate.push({
              booking_id: booking.id, house_id: booking.house_id, alarm_type: setting.alarm_type, check_in: booking.check_in, days_before: setting.days_before, alarm_time: calc.alarm_time_trimmed, scheduled_local: calc.scheduled_local, scheduled_for: calc.scheduled_for, reason: 'missing_future_alarm'
            });
          }
        }
      }
    }
  }

  for (const log of activeLogs) {
    if (!allValidBookingIds.has(log.booking_id)) {
      toObsolete.push({ log_id: log.id, booking_id: log.booking_id, house_id: log.house_id, alarm_type: log.alarm_type, scheduled_for: log.scheduled_for, status: log.status, reason: 'booking_deleted' });
    }
  }

  const sortFn = (a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime();
  toCreate.sort(sortFn);
  toObsolete.sort(sortFn);
  unchanged.sort(sortFn);
  skippedPast.sort(sortFn);
  conflicts.sort(sortFn);

  // Filter unique obsolete elements just in case multiple reasons matched
  const uniqueToObsoleteMap = new Map();
  for (const obs of toObsolete) {
    if (!uniqueToObsoleteMap.has(obs.log_id)) {
      uniqueToObsoleteMap.set(obs.log_id, obs);
    }
  }
  const uniqueToObsolete = Array.from(uniqueToObsoleteMap.values());
  uniqueToObsolete.sort(sortFn);

  return { toCreate, toObsolete: uniqueToObsolete, unchanged, skippedPast, conflicts, diagnostics };
}

export async function executeReconciliation({
  supabase,
  houseId = null,
  now = new Date(),
  daysAhead = 60
}) {
  const pastDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const futureDate = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const pastStr = getMadridDateString(pastDate);
  const futureStr = getMadridDateString(futureDate);

  // 1. Bookings en el horizonte
  let bookingsQuery = supabase
    .from('bookings')
    .select('id, check_in, check_out, house_id')
    .gte('check_in', pastStr)
    .lte('check_in', futureStr);

  if (houseId) {
    bookingsQuery = bookingsQuery.eq('house_id', houseId);
  }

  const { data: bookingsData, error: bookingsErr } = await bookingsQuery;
  if (bookingsErr) throw bookingsErr;

  // 2. Settings vigentes
  let settingsQuery = supabase
    .from('alarm_settings')
    .select('id, house_id, alarm_type, is_enabled, days_before, alarm_time');

  if (houseId) {
    settingsQuery = settingsQuery.eq('house_id', houseId);
  }

  const { data: settingsData, error: settingsErr } = await settingsQuery;
  if (settingsErr) throw settingsErr;

  // 3. Logs activos (pending y failed)
  let activeQuery = supabase
    .from('alarm_log')
    .select('id, booking_id, house_id, alarm_type, scheduled_for, status, sent_at, retry_count, last_attempt_at')
    .in('status', ['pending', 'failed']);

  if (houseId) {
    activeQuery = activeQuery.eq('house_id', houseId);
  }

  const { data: activeLogs, error: activeLogsErr } = await activeQuery;
  if (activeLogsErr) throw activeLogsErr;

  // 4. Logs históricos (sent y obsolete) para las reservas del horizonte
  const horizonBookingIds = (bookingsData || []).map(b => b.id);
  let historicalLogs = [];
  if (horizonBookingIds.length > 0) {
    let histQuery = supabase
      .from('alarm_log')
      .select('id, booking_id, house_id, alarm_type, scheduled_for, status, sent_at, retry_count, last_attempt_at')
      .in('status', ['sent', 'obsolete'])
      .in('booking_id', horizonBookingIds);

    if (houseId) {
      histQuery = histQuery.eq('house_id', houseId);
    }

    const { data: histData, error: histErr } = await histQuery;
    if (histErr) throw histErr;
    historicalLogs = histData || [];
  }

  // 5. Reservas activas fuera de horizonte
  const activeBookingIds = new Set((activeLogs || []).map(l => l.booking_id));
  const bookingIdsToCheck = [];
  for (const bId of activeBookingIds) {
    if (!horizonBookingIds.includes(bId)) {
      bookingIdsToCheck.push(bId);
    }
  }

  let extraBookings = [];
  if (bookingIdsToCheck.length > 0) {
    let extraQuery = supabase
      .from('bookings')
      .select('id, house_id')
      .in('id', bookingIdsToCheck);
    if (houseId) {
      extraQuery = extraQuery.eq('house_id', houseId);
    }
    const { data: exData, error: exErr } = await extraQuery;
    if (exErr) throw exErr;
    extraBookings = exData || [];
  }
  const allValidBookingIds = new Set([...horizonBookingIds, ...extraBookings.map(b => b.id)]);

  // 6. Cálculo algorítmico de reconciliación
  const result = calculateReconciliation({
    bookingsData: bookingsData || [],
    settingsData: settingsData || [],
    activeLogs: activeLogs || [],
    historicalLogs: historicalLogs || [],
    allValidBookingIds,
    now
  });

  // 7. Aplicación de cambios en base de datos
  // 7.1 TO_OBSOLETE: Marcar obsoletos los registros desfasados (NUNCA sent ni processing)
  let obsoletedCount = 0;
  if (result.toObsolete.length > 0) {
    const obsoleteIds = result.toObsolete.map(o => o.log_id);
    const { data: obsData, error: obsErr } = await supabase
      .from('alarm_log')
      .update({ status: 'obsolete' })
      .in('id', obsoleteIds)
      .in('status', ['pending', 'failed'])
      .select('id');

    if (obsErr) {
      console.error('[reconciliation] Error en TO_OBSOLETE:', obsErr);
      throw new Error('Error al actualizar alarmas desfasadas a estado obsoleto.');
    }
    obsoletedCount = obsData ? obsData.length : result.toObsolete.length;
  }

  // 7.2 TO_CREATE: Insertar los nuevos avisos pendientes
  let createdCount = 0;
  if (result.toCreate.length > 0) {
    const insertRows = result.toCreate.map(c => ({
      booking_id: c.booking_id,
      house_id: c.house_id,
      alarm_type: c.alarm_type,
      scheduled_for: c.scheduled_for,
      status: 'pending'
    }));

    let insData, insErr;
    try {
      const res = await supabase
        .from('alarm_log')
        .upsert(insertRows, {
          onConflict: 'booking_id,alarm_type,scheduled_for',
          ignoreDuplicates: true
        })
        .select('id');
      insData = res.data;
      insErr = res.error;
    } catch (e) {
      insErr = e;
    }

    if (insErr) {
      const res = await supabase
        .from('alarm_log')
        .insert(insertRows)
        .select('id');
      insData = res.data;
      insErr = res.error;
    }

    if (insErr) {
      console.error('[reconciliation] Error en TO_CREATE:', insErr);
      throw new Error('Error al crear nuevos avisos pendientes de alarma.');
    }
    createdCount = insData ? insData.length : insertRows.length;
  }

  return {
    ok: true,
    summary: {
      toCreate: result.toCreate.length,
      createdCount,
      toObsolete: result.toObsolete.length,
      obsoletedCount,
      unchanged: result.unchanged.length,
      skippedPast: result.skippedPast.length,
      conflicts: result.conflicts.length,
      diagnostics: result.diagnostics.length
    },
    details: result
  };
}
