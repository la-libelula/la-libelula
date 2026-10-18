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
  const toReactivate = [];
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
          } else if (exactMatchLog.status === 'processing') {
            unchanged.push({ booking_id: exactMatchLog.booking_id, house_id: exactMatchLog.house_id, alarm_type: exactMatchLog.alarm_type, scheduled_for: exactMatchLog.scheduled_for, status: exactMatchLog.status, reason: 'processing_in_progress' });
          } else if (exactMatchLog.status === 'obsolete') {
            if (expectedEpoch <= now.getTime()) {
              skippedPast.push({
                booking_id: booking.id,
                house_id: booking.house_id,
                alarm_type: setting.alarm_type,
                check_in: booking.check_in,
                days_before: setting.days_before,
                alarm_time: calc.alarm_time_trimmed,
                scheduled_local: calc.scheduled_local,
                scheduled_for: calc.scheduled_for,
                reason: 'past_obsolete_not_reactivated'
              });
            } else {
              toReactivate.push({
                log_id: exactMatchLog.id,
                booking_id: exactMatchLog.booking_id,
                house_id: exactMatchLog.house_id,
                alarm_type: exactMatchLog.alarm_type,
                scheduled_for: exactMatchLog.scheduled_for,
                status: 'obsolete',
                reason: 'reactivate_obsolete_match'
              });
            }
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
  toReactivate.sort(sortFn);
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

  // Filter unique reactivate elements
  const uniqueToReactivateMap = new Map();
  for (const r of toReactivate) {
    if (!uniqueToReactivateMap.has(r.log_id)) {
      uniqueToReactivateMap.set(r.log_id, r);
    }
  }
  const uniqueToReactivate = Array.from(uniqueToReactivateMap.values());
  uniqueToReactivate.sort(sortFn);

  return { toCreate, toReactivate: uniqueToReactivate, toObsolete: uniqueToObsolete, unchanged, skippedPast, conflicts, diagnostics };
}

export async function executeReconciliation({
  supabase,
  houseId = null,
  now = new Date(),
  daysAhead = 365
}) {
  const pastDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const futureDate = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const pastStr = getMadridDateString(pastDate);
  const futureStr = getMadridDateString(futureDate);

  // Helper de paginación robusta para PostgREST
  async function fetchAllRows(createQueryFn, pageSize = 1000) {
    let allData = [];
    let from = 0;
    let hasMore = true;

    while (hasMore) {
      const query = createQueryFn();
      if (typeof query.range === 'function') {
        const { data, error } = await query.range(from, from + pageSize - 1);
        if (error) throw error;
        if (!data || data.length === 0) break;
        allData.push(...data);
        if (data.length < pageSize) {
          hasMore = false;
        } else {
          from += pageSize;
        }
      } else {
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
      }
    }
    return allData;
  }

  // 1. Bookings en el horizonte (hasta 365 días) con paginación
  const bookingsData = await fetchAllRows(() => {
    let q = supabase
      .from('bookings')
      .select('id, check_in, check_out, house_id')
      .gte('check_in', pastStr)
      .lte('check_in', futureStr);
    if (houseId) q = q.eq('house_id', houseId);
    return q;
  });

  // 2. Settings vigentes con paginación
  const settingsData = await fetchAllRows(() => {
    let q = supabase
      .from('alarm_settings')
      .select('id, house_id, alarm_type, is_enabled, days_before, alarm_time');
    if (houseId) q = q.eq('house_id', houseId);
    return q;
  });

  // 3. Logs activos (pending y failed) con paginación
  const activeLogs = await fetchAllRows(() => {
    let q = supabase
      .from('alarm_log')
      .select('id, booking_id, house_id, alarm_type, scheduled_for, status, sent_at, retry_count, last_attempt_at')
      .in('status', ['pending', 'failed']);
    if (houseId) q = q.eq('house_id', houseId);
    return q;
  });

  // CONTROL DE INTEGRIDAD / CIRCUIT BREAKER:
  // Si hay más de 5 logs activos pero bookingsData devolvió 0 registros,
  // abortamos para evitar marcar erróneamente avisos legítimos como 'booking_deleted' por caída de lectura.
  if ((!bookingsData || bookingsData.length === 0) && activeLogs && activeLogs.length > 5) {
    throw new Error(`CIRCUIT BREAKER: Abortada reconciliación por seguridad. Se detectaron ${activeLogs.length} logs activos pero 0 reservas en el horizonte.`);
  }

  // 4. Logs históricos (sent y obsolete) para las reservas del horizonte
  const horizonBookingIds = (bookingsData || []).map(b => b.id);
  let historicalLogs = [];
  if (horizonBookingIds.length > 0) {
    // Si hay muchos IDs, consultar en lotes
    const chunkSize = 100;
    for (let i = 0; i < horizonBookingIds.length; i += chunkSize) {
      const chunk = horizonBookingIds.slice(i, i + chunkSize);
      let histQuery = supabase
        .from('alarm_log')
        .select('id, booking_id, house_id, alarm_type, scheduled_for, status, sent_at, retry_count, last_attempt_at')
        .in('status', ['sent', 'obsolete'])
        .in('booking_id', chunk);

      if (houseId) {
        histQuery = histQuery.eq('house_id', houseId);
      }

      const { data: histData, error: histErr } = await histQuery;
      if (histErr) throw histErr;
      if (histData) historicalLogs.push(...histData);
    }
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
    const chunkSize = 100;
    for (let i = 0; i < bookingIdsToCheck.length; i += chunkSize) {
      const chunk = bookingIdsToCheck.slice(i, i + chunkSize);
      let extraQuery = supabase
        .from('bookings')
        .select('id, house_id')
        .in('id', chunk);
      if (houseId) {
        extraQuery = extraQuery.eq('house_id', houseId);
      }
      const { data: exData, error: exErr } = await extraQuery;
      if (exErr) {
        throw new Error(`Error verificando reservas fuera de horizonte: ${exErr.message}`);
      }
      if (exData) {
        extraBookings.push(...exData);
      }
    }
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

  // 6.1 Diagnósticos para reservas de última hora (same-day / late bookings):
  // Si un aviso fue omitido por horario pasado (skippedPast) para una reserva cercana (check-in <= 48h)
  for (const sp of result.skippedPast) {
    if (sp.check_in) {
      const checkInDate = new Date(sp.check_in + 'T00:00:00Z');
      const timeDiff = checkInDate.getTime() - now.getTime();
      if (timeDiff >= -24 * 60 * 60 * 1000 && timeDiff <= 48 * 60 * 60 * 1000) {
        result.diagnostics.push({
          booking_id: sp.booking_id,
          house_id: sp.house_id,
          alarm_type: sp.alarm_type,
          reason: 'last_minute_booking_passed_notice',
          detail: `Aviso no emitido porque la hora de antelación prevista (${sp.alarm_time || 'configurada'}) ya había vencido cuando se sincronizó la reserva.`
        });
      }
    }
  }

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

  // 7.3 TO_REACTIVATE: Reactivar avisos obsoletos cuyo horario vuelve a ser válido
  let reactivatedCount = 0;
  if (result.toReactivate && result.toReactivate.length > 0) {
    const reactivateIds = result.toReactivate.map(r => r.log_id);
    let reactivateQuery = supabase
      .from('alarm_log')
      .update({
        status: 'pending',
        retry_count: 0,
        last_attempt_at: null
      })
      .in('id', reactivateIds)
      .eq('status', 'obsolete');

    if (houseId) {
      reactivateQuery = reactivateQuery.eq('house_id', houseId);
    }

    const { data: reactData, error: reactErr } = await reactivateQuery.select('id');

    if (reactErr) {
      console.error('[reconciliation] Error en TO_REACTIVATE:', reactErr);
      throw new Error(`Error al reactivar avisos de alarma existentes: ${reactErr.message || 'Fallo en base de datos'}`);
    }

    if (!reactData || reactData.length === 0) {
      console.error('[reconciliation] Advertencia en TO_REACTIVATE: No se actualizó ninguna fila de las solicitadas.', reactivateIds);
      throw new Error('No se pudo reactivar ningún aviso de alarma en la base de datos (0 filas afectadas).');
    }

    reactivatedCount = reactData.length;
  }

  return {
    ok: true,
    summary: {
      toCreate: result.toCreate.length,
      createdCount,
      toReactivate: result.toReactivate.length,
      reactivatedCount,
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
