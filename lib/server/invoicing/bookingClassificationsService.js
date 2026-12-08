const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const BOOKING_CLASSIFICATIONS = {
  NORMAL: 'normal',
  DEFERRED: 'deferred',
  NON_BILLABLE: 'non_billable'
};

export const DEFERRED_REASONS = {
  fiscal_clarification: 'Pendiente de aclaración fiscal',
  awaiting_customer_data: 'Esperando datos fiscales del cliente',
  awaiting_payment_confirmation: 'Esperando confirmación de cobro',
  other: 'Otro motivo'
};

export const NON_BILLABLE_REASONS = {
  friends_family_free: 'Estancia gratuita de amigos o familiares',
  owner_personal_use: 'Uso personal de la vivienda',
  cancelled_no_payment: 'Reserva cancelada sin cobro',
  other_justified: 'Otro motivo justificado'
};

function httpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function cleanStr(val, maxLen = 600) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

export function mapClassificationRowToUi(row) {
  if (!row || row.classification === BOOKING_CLASSIFICATIONS.NORMAL) {
    return {
      status: BOOKING_CLASSIFICATIONS.NORMAL,
      reasonCode: null,
      reasonLabel: null,
      reviewDate: null,
      notes: '',
      classifiedAt: null,
      updatedBy: null
    };
  }
  return {
    status: row.classification,
    reasonCode: row.reason_code || null,
    reasonLabel: row.reason_label || null,
    reviewDate: row.review_date || null,
    notes: row.notes || '',
    classifiedAt: row.classified_at || row.updated_at || null,
    updatedBy: row.updated_by || null
  };
}

export async function setBookingClassification(supabase, payload, actorUserId) {
  if (!payload || typeof payload !== 'object') {
    throw httpError(400, 'Solicitud de clasificación inválida.');
  }

  const bookingId = typeof payload.bookingId === 'string' ? payload.bookingId.trim() : '';
  if (!UUID_RE.test(bookingId)) {
    throw httpError(400, 'Identificador de reserva inválido.');
  }

  const classification = String(payload.classification || '').trim();
  if (
    classification !== BOOKING_CLASSIFICATIONS.NORMAL &&
    classification !== BOOKING_CLASSIFICATIONS.DEFERRED &&
    classification !== BOOKING_CLASSIFICATIONS.NON_BILLABLE
  ) {
    throw httpError(400, 'Clasificación no válida (debe ser normal, deferred o non_billable).');
  }

  const { data: booking, error: bErr } = await supabase
    .from('bookings')
    .select('id, house_id, guest_name, total_amount, deposit')
    .eq('id', bookingId)
    .maybeSingle();

  if (bErr) throw new Error(`Error al consultar la reserva: ${bErr.message}`);
  if (!booking) throw httpError(404, 'La reserva indicada no existe en STAGING.');

  // Comprobar documentos emitidos y cobros efectivos de esta reserva
  const [{ data: issuedDocs, error: dErr }, { data: payments, error: pErr }] = await Promise.all([
    supabase
      .from('invoicing_documents')
      .select('id, document_number, document_kind, status, total_cents')
      .eq('source_booking_id', bookingId)
      .neq('status', 'draft'),
    supabase
      .from('invoicing_payments')
      .select('id, amount_cents, payment_scope')
      .eq('source_booking_id', bookingId)
  ]);

  if (dErr) throw new Error(`Error al comprobar facturas de la reserva: ${dErr.message}`);
  if (pErr) throw new Error(`Error al comprobar cobros de la reserva: ${pErr.message}`);

  const hasIssuedDocs = Array.isArray(issuedDocs) && issuedDocs.length > 0;
  const grossCollectedCents = (payments || [])
    .filter((p) => p.payment_scope === 'gross_customer')
    .reduce((acc, p) => acc + (Number(p.amount_cents) || 0), 0);
  const bookingTotal = Number(booking.total_amount || 0);
  const bookingDeposit = Number(booking.deposit || 0);

  // Nunca permitir ocultar o anular facturas emitidas mediante clasificación administrativa
  if (classification !== BOOKING_CLASSIFICATIONS.NORMAL && hasIssuedDocs) {
    throw httpError(
      409,
      'Esta reserva ya tiene facturas emitidas. Esta clasificación no puede anular ni sustituir una factura rectificativa.',
      'HAS_ISSUED_DOCUMENTS'
    );
  }

  let reasonCode = null;
  let reasonLabel = null;
  let reviewDate = null;
  const notes = cleanStr(payload.notes, 600);

  if (classification === BOOKING_CLASSIFICATIONS.DEFERRED) {
    const rawCode = String(payload.reasonCode || '').trim();
    if (!Object.prototype.hasOwnProperty.call(DEFERRED_REASONS, rawCode)) {
      throw httpError(400, 'Selecciona un motivo válido para el aplazamiento.');
    }
    reasonCode = rawCode;
    reasonLabel = DEFERRED_REASONS[rawCode];
    if (payload.reviewDate) {
      const rd = String(payload.reviewDate).trim();
      if (!DATE_RE.test(rd)) {
        throw httpError(400, 'La fecha prevista de revisión debe tener formato AAAA-MM-DD.');
      }
      reviewDate = rd;
    }
  } else if (classification === BOOKING_CLASSIFICATIONS.NON_BILLABLE) {
    // Bloquear exclusión directa si existen importes positivos, cobros o anticipos
    if (bookingTotal > 0 || grossCollectedCents > 0 || bookingDeposit > 0) {
      throw httpError(
        409,
        'Esta reserva tiene importes económicos, anticipos o cobros registrados. No puede excluirse directamente como no facturable; aplázala con el motivo «Pendiente de aclaración fiscal».',
        'REQUIRES_DEFERRED_FISCAL_REVIEW'
      );
    }

    const rawCode = String(payload.reasonCode || '').trim();
    if (!Object.prototype.hasOwnProperty.call(NON_BILLABLE_REASONS, rawCode)) {
      throw httpError(400, 'Selecciona un motivo válido para marcar la reserva como no facturable.');
    }
    if (notes.length < 5) {
      throw httpError(
        400,
        'Las observaciones son obligatorias para justificar una reserva no facturable (mínimo 5 caracteres).'
      );
    }
    reasonCode = rawCode;
    reasonLabel = NON_BILLABLE_REASONS[rawCode];
  }

  // Leer estado previo para auditoría
  const { data: prevRow, error: prevErr } = await supabase
    .from('invoicing_booking_classifications')
    .select('*')
    .eq('booking_id', bookingId)
    .maybeSingle();

  if (prevErr) {
    if (/invoicing_booking_classifications/i.test(prevErr.message || '')) {
      throw httpError(
        500,
        'Falta ejecutar el script SQL de F5.4.1 (f5_4_1_invoicing_booking_classifications_staging.sql) en STAGING.'
      );
    }
    throw new Error(`Error al consultar la clasificación actual: ${prevErr.message}`);
  }

  const nowIso = new Date().toISOString();
  const upsertRow = {
    booking_id: bookingId,
    classification,
    reason_code: reasonCode,
    reason_label: reasonLabel,
    review_date: reviewDate,
    notes: classification === BOOKING_CLASSIFICATIONS.NORMAL ? null : notes || null,
    updated_by: actorUserId || null,
    classified_at: nowIso,
    updated_at: nowIso
  };

  const { data: savedRow, error: saveErr } = await supabase
    .from('invoicing_booking_classifications')
    .upsert(upsertRow, { onConflict: 'booking_id' })
    .select('*')
    .single();

  if (saveErr) {
    throw new Error(`No se pudo guardar la clasificación de la reserva: ${saveErr.message}`);
  }

  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'booking_classification',
    target_document_id: null,
    target_entity_id: bookingId,
    action:
      classification === BOOKING_CLASSIFICATIONS.NORMAL
        ? 'recover_booking_billing'
        : classification === BOOKING_CLASSIFICATIONS.DEFERRED
          ? 'defer_booking_billing'
          : 'mark_booking_non_billable',
    actor_user_id: actorUserId || null,
    before_state: prevRow
      ? {
          classification: prevRow.classification,
          reason_code: prevRow.reason_code,
          review_date: prevRow.review_date,
          notes: prevRow.notes
        }
      : { classification: BOOKING_CLASSIFICATIONS.NORMAL },
    after_state: {
      classification: savedRow.classification,
      reason_code: savedRow.reason_code,
      reason_label: savedRow.reason_label,
      review_date: savedRow.review_date,
      notes: savedRow.notes
    }
  });

  return {
    bookingId,
    classification: mapClassificationRowToUi(savedRow)
  };
}
