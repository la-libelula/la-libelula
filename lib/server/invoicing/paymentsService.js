import { createHash } from 'node:crypto';
import { eurosToCents, centsToEuros } from '../../../src/utils/invoicingCalculator.js';
import { getInvoicingRuntimeConfig } from './runtimeConfig.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_METHODS = new Set([
  'bizum',
  'bank_transfer',
  'transfer',
  'card',
  'cash',
  'platform',
  'other'
]);
const VALID_SCOPES = new Set(['gross_customer', 'platform_net_payout']);

export const PAYMENT_METHOD_LABELS = {
  bizum: 'Bizum',
  bank_transfer: 'Transferencia bancaria',
  transfer: 'Transferencia bancaria',
  card: 'Tarjeta',
  cash: 'Efectivo',
  platform: 'Plataforma de reservas',
  other: 'Otra'
};

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isUuid(val) {
  return typeof val === 'string' && UUID_RE.test(val.trim());
}

export function mapPaymentRowToUi(row, { reversedIds = new Set(), invoicedByPayment = new Map() } = {}) {
  const invInfo = invoicedByPayment.get(row.id) || null;
  return {
    id: row.id,
    bookingId: row.source_booking_id || row.booking_id,
    houseId: row.house_id,
    movementType: row.movement_type,
    paymentScope: row.payment_scope,
    paymentMethod: row.payment_method,
    paymentMethodLabel: PAYMENT_METHOD_LABELS[row.payment_method] || row.payment_method,
    amountCents: Number(row.amount_cents) || 0,
    amount: centsToEuros(Number(row.amount_cents) || 0),
    paymentDate: row.payment_date,
    reversesPaymentId: row.reverses_payment_id || null,
    isReversed: reversedIds.has(row.id),
    invoicedDocumentId: invInfo?.id || null,
    invoicedDocumentNumber: invInfo?.document_number || null,
    notes: row.notes || '',
    createdAt: row.created_at
  };
}

export async function listPayments(supabase, bookingId = null) {
  let query = supabase
    .from('invoicing_payments')
    .select('*')
    .order('payment_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (bookingId) {
    if (!isUuid(bookingId)) throw httpError(400, 'Identificador de reserva inválido.');
    query = query.eq('source_booking_id', bookingId.trim());
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new Error(`No se pudieron cargar los cobros: ${error.message}`);
  }

  const reversedIds = new Set(
    (rows || []).filter((r) => r.reverses_payment_id).map((r) => r.reverses_payment_id)
  );

  let docsQuery = supabase
    .from('invoicing_documents')
    .select('id, document_number, source_payment_id')
    .in('status', ['issued', 'simulated_issued'])
    .not('source_payment_id', 'is', null);

  if (bookingId) {
    docsQuery = docsQuery.eq('source_booking_id', bookingId.trim());
  }

  const { data: advDocs } = await docsQuery;
  const invoicedByPayment = new Map();
  for (const d of advDocs || []) {
    if (d.source_payment_id) {
      invoicedByPayment.set(d.source_payment_id, d);
    }
  }

  return (rows || []).map((r) => mapPaymentRowToUi(r, { reversedIds, invoicedByPayment }));
}

export async function recordPayment(supabase, payload, actorUserId) {
  if (!payload || typeof payload !== 'object') {
    throw httpError(400, 'Cuerpo de cobro inválido.');
  }

  if (payload.action === 'reverse' || payload.movementType === 'reversal') {
    return reversePayment(supabase, payload.reversesPaymentId, payload.notes, actorUserId);
  }

  const bookingId = isUuid(payload.bookingId) ? payload.bookingId.trim() : null;
  if (!bookingId) {
    throw httpError(400, 'Debes indicar la reserva asociada al cobro.');
  }

  const { data: booking, error: bErr } = await supabase
    .from('bookings')
    .select('id, house_id')
    .eq('id', bookingId)
    .maybeSingle();

  if (bErr) throw new Error(`Error al validar la reserva: ${bErr.message}`);
  if (!booking) throw httpError(404, 'La reserva indicada no existe.');

  if (payload.amount === '' || payload.amount === null || payload.amount === undefined) {
    throw httpError(400, 'Introduce un importe recibido válido mayor que 0.');
  }
  const amountCents = eurosToCents(payload.amount);
  if (Number.isNaN(amountCents) || amountCents <= 0) {
    throw httpError(400, 'El importe recibido debe ser un número positivo mayor que 0.');
  }
  if (amountCents > 10000000) {
    throw httpError(400, 'El importe supera el límite operativo permitido.');
  }

  const todayISO = new Date().toISOString().slice(0, 10);
  const paymentDate =
    typeof payload.paymentDate === 'string' && DATE_RE.test(payload.paymentDate.trim())
      ? payload.paymentDate.trim()
      : todayISO;

  const rawMethod = VALID_METHODS.has(payload.paymentMethod)
    ? payload.paymentMethod
    : 'bizum';
  const paymentMethod = rawMethod === 'transfer' ? 'bank_transfer' : rawMethod;
  const paymentScope = VALID_SCOPES.has(payload.paymentScope)
    ? payload.paymentScope
    : 'gross_customer';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 500) : null;
  const rawIdemKey = typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim().slice(0, 120) : '';
  const idempotencyKey = rawIdemKey || null;
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ bookingId: booking.id, amountCents, paymentDate, paymentMethod, paymentScope, notes: notes || '' }))
    .digest('hex');

  // 1. Protección por clave de idempotencia (reintentos / doble pulsación)
  if (idempotencyKey) {
    const { data: existingIdem } = await supabase
      .from('invoicing_idempotency_keys')
      .select('request_hash, response_payload')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingIdem) {
      if (existingIdem.request_hash && existingIdem.request_hash !== requestHash) {
        throw httpError(409, 'La solicitud repetida contiene datos distintos al cobro ya procesado.');
      }
      if (existingIdem.response_payload) {
        return existingIdem.response_payload;
      }
    }
  }

  // 2. Barrera anti-duplicado accidental en ventana corta (15 s) para el mismo cobro exacto
  const recentThresholdIso = new Date(Date.now() - 15000).toISOString();
  const { data: recentDup } = await supabase
    .from('invoicing_payments')
    .select('*')
    .eq('source_booking_id', booking.id)
    .eq('movement_type', 'payment')
    .eq('payment_scope', paymentScope)
    .eq('payment_method', paymentMethod)
    .eq('amount_cents', amountCents)
    .eq('payment_date', paymentDate)
    .gte('created_at', recentThresholdIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (recentDup) {
    const { data: dupRev } = await supabase
      .from('invoicing_payments')
      .select('id')
      .eq('reverses_payment_id', recentDup.id)
      .maybeSingle();
    if (!dupRev) {
      return mapPaymentRowToUi(recentDup);
    }
  }

  const runtime = getInvoicingRuntimeConfig();
  const actorField = runtime.isProductionFiscal
    ? { created_by: actorUserId || null }
    : { recorded_by: actorUserId || null };

  const { data: inserted, error: insErr } = await supabase
    .from('invoicing_payments')
    .insert({
      source_booking_id: booking.id,
      booking_id: booking.id,
      house_id: booking.house_id,
      movement_type: 'payment',
      payment_scope: paymentScope,
      payment_method: paymentMethod,
      amount_cents: amountCents,
      payment_date: paymentDate,
      notes: notes || null,
      ...actorField
    })
    .select('*')
    .single();

  if (insErr || !inserted) {
    throw new Error(`No se pudo registrar el cobro: ${insErr?.message || 'Error'}`);
  }

  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'payment',
    target_document_id: null,
    target_entity_id: inserted.id,
    action: 'record_payment',
    actor_user_id: actorUserId || null,
    before_state: null,
    after_state: {
      id: inserted.id,
      source_booking_id: inserted.source_booking_id,
      house_id: inserted.house_id,
      movement_type: inserted.movement_type,
      payment_scope: inserted.payment_scope,
      payment_method: inserted.payment_method,
      amount_cents: inserted.amount_cents,
      payment_date: inserted.payment_date
    }
  });

  // Si la reserva estaba marcada como no facturable, reactivarla automáticamente para revisión fiscal
  if (inserted.source_booking_id && Number(inserted.amount_cents) > 0) {
    const { data: prevCls } = await supabase
      .from('invoicing_booking_classifications')
      .select('*')
      .eq('booking_id', inserted.source_booking_id)
      .maybeSingle();

    if (prevCls?.classification === 'non_billable') {
      const nowIso = new Date().toISOString();
      const autoNotes =
        'Revisión automática: se registró un cobro sobre una reserva clasificada como no facturable.';
      await supabase
        .from('invoicing_booking_classifications')
        .update({
          classification: 'deferred',
          reason_code: 'fiscal_clarification',
          reason_label: 'Pendiente de aclaración fiscal',
          notes: autoNotes,
          updated_by: actorUserId || null,
          updated_at: nowIso
        })
        .eq('booking_id', inserted.source_booking_id);

      await supabase.from('invoicing_audit_log').insert({
        entity_type: 'booking_classification',
        target_document_id: null,
        target_entity_id: inserted.source_booking_id,
        action: 'auto_reopen_on_payment',
        actor_user_id: actorUserId || null,
        before_state: {
          classification: prevCls.classification,
          reason_code: prevCls.reason_code,
          notes: prevCls.notes
        },
        after_state: {
          classification: 'deferred',
          reason_code: 'fiscal_clarification',
          reason_label: 'Pendiente de aclaración fiscal',
          notes: autoNotes,
          trigger_payment_id: inserted.id
        }
      });
    }
  }

  const mappedResult = mapPaymentRowToUi(inserted);

  if (idempotencyKey) {
    try {
      await supabase.from('invoicing_idempotency_keys').insert({
        idempotency_key: idempotencyKey,
        operation: 'record_payment',
        actor_user_id: actorUserId || null,
        request_hash: requestHash,
        response_payload: mappedResult
      });
    } catch {
      // Ignorar conflicto de clave si otra petición idéntica la registró simultáneamente
    }
  }

  return mappedResult;
}

export async function reversePayment(supabase, paymentId, notes, actorUserId) {
  if (!isUuid(paymentId)) {
    throw httpError(400, 'Identificador de cobro inválido.');
  }

  const { data: orig, error: findErr } = await supabase
    .from('invoicing_payments')
    .select('*')
    .eq('id', paymentId.trim())
    .maybeSingle();

  if (findErr) throw new Error(`Error al localizar el cobro: ${findErr.message}`);
  if (!orig) throw httpError(404, 'El cobro indicado no existe.');
  if (orig.movement_type !== 'payment') {
    throw httpError(400, 'Solo se puede revertir un movimiento de cobro original.');
  }

  // Comprobar que no haya sido ya revertido
  const { data: existingRev } = await supabase
    .from('invoicing_payments')
    .select('id')
    .eq('reverses_payment_id', orig.id)
    .maybeSingle();

  if (existingRev) {
    throw httpError(409, 'Este cobro ya fue revertido anteriormente.');
  }

  // Comprobar que no tenga una factura de anticipo confirmada vinculada (real o simulada)
  const { data: linkedAdv } = await supabase
    .from('invoicing_documents')
    .select('id, document_number')
    .eq('source_payment_id', orig.id)
    .in('status', ['issued', 'simulated_issued'])
    .maybeSingle();

  if (linkedAdv) {
    throw httpError(
      409,
      `Este cobro ya está facturado en el anticipo ${linkedAdv.document_number}. Emite una factura rectificativa si necesitas corregirlo.`
    );
  }

  const reason =
    typeof notes === 'string' && notes.trim()
      ? notes.trim().slice(0, 500)
      : 'Anulación compensatoria de cobro erróneo.';

  const todayISO = new Date().toISOString().slice(0, 10);
  const runtime = getInvoicingRuntimeConfig();
  const actorField = runtime.isProductionFiscal
    ? { created_by: actorUserId || null }
    : { recorded_by: actorUserId || null };
  const normalizedMethod = orig.payment_method === 'transfer' ? 'bank_transfer' : orig.payment_method;
  const { data: revRow, error: revErr } = await supabase
    .from('invoicing_payments')
    .insert({
      source_booking_id: orig.source_booking_id,
      booking_id: orig.booking_id,
      house_id: orig.house_id,
      movement_type: 'reversal',
      payment_scope: orig.payment_scope,
      payment_method: normalizedMethod,
      amount_cents: -Math.abs(Number(orig.amount_cents)),
      payment_date: todayISO,
      reverses_payment_id: orig.id,
      notes: reason,
      ...actorField
    })
    .select('*')
    .single();

  if (revErr || !revRow) {
    throw new Error(`No se pudo registrar el movimiento compensatorio: ${revErr?.message || 'Error'}`);
  }

  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'payment',
    target_document_id: null,
    target_entity_id: revRow.id,
    action: 'reverse_payment',
    actor_user_id: actorUserId || null,
    before_state: { original_payment_id: orig.id, amount_cents: orig.amount_cents },
    after_state: {
      id: revRow.id,
      reverses_payment_id: orig.id,
      amount_cents: revRow.amount_cents
    }
  });

  return mapPaymentRowToUi(revRow);
}
