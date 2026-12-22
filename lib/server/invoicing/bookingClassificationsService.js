const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const BOOKING_CLASSIFICATIONS = {
  NORMAL: 'normal',
  DEFERRED: 'deferred',
  NON_BILLABLE: 'non_billable'
};

export const DEFERRED_REASONS = {
  fiscal_clarification: 'Pendiente de aclaración fiscal',
  expense_reimbursement_review: 'Reembolso de gastos (pendiente de aclaración fiscal)',
  awaiting_customer_data: 'Esperando datos fiscales del cliente',
  awaiting_payment_confirmation: 'Esperando confirmación de cobro',
  other: 'Otros motivos'
};

export const NON_BILLABLE_REASONS = {
  owner_personal_use: 'Uso propio de la vivienda',
  friends_family_free: 'Cesión gratuita a familiares o amigos',
  expense_reimbursement: 'Reembolso de gastos justificados',
  cancelled_booking: 'Reserva cancelada',
  duplicate_or_erroneous: 'Reserva duplicada o errónea',
  other_justified: 'Otros motivos'
};

// Compatibilidad con registros históricos de F5.4.1
const LEGACY_NON_BILLABLE_ALIASES = {
  cancelled_no_payment: 'cancelled_booking'
};

const COMMERCIAL_OTA_CHANNELS = new Set(['booking', 'airbnb']);

/**
 * Evalúa si una reserva puede clasificarse directamente como `non_billable`
 * o si debe registrarse como `deferred` (Pendiente de aclaración fiscal) para
 * proteger ingresos comerciales o contraprestaciones cuyo tratamiento fiscal
 * aún no está resuelto.
 */
export function evaluateBookingClassificationEligibility({
  classification,
  reasonCode,
  bookingTotal = 0,
  grossCollectedCents = 0,
  channelId = '',
  hasIssuedDocs = false,
  notes = ''
}) {
  const normalizedReason = LEGACY_NON_BILLABLE_ALIASES[reasonCode] || reasonCode;
  const total = Number(bookingTotal || 0);
  const collected = Number(grossCollectedCents || 0);
  const channel = String(channelId || '').trim().toLowerCase();
  const isCommercialOta = COMMERCIAL_OTA_CHANNELS.has(channel);
  const cleanNotes = typeof notes === 'string' ? notes.trim() : '';

  if (classification !== BOOKING_CLASSIFICATIONS.NORMAL && hasIssuedDocs) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'HAS_ISSUED_DOCUMENTS',
      requiresFiscalClarification: false,
      message:
        'Esta reserva ya tiene facturas emitidas. Esta clasificación no puede anular ni sustituir una factura rectificativa.'
    };
  }

  if (classification === BOOKING_CLASSIFICATIONS.NORMAL) {
    return { allowed: true, normalizedReason: null };
  }

  if (classification === BOOKING_CLASSIFICATIONS.DEFERRED) {
    const isDeferredReason = Object.prototype.hasOwnProperty.call(DEFERRED_REASONS, normalizedReason);
    const isNonBillableReason = Object.prototype.hasOwnProperty.call(NON_BILLABLE_REASONS, normalizedReason);
    if (!isDeferredReason && !isNonBillableReason) {
      return {
        allowed: false,
        statusCode: 400,
        code: 'INVALID_REASON',
        requiresFiscalClarification: false,
        message: 'Selecciona un motivo válido para registrar la reserva como pendiente de aclaración fiscal.'
      };
    }
    if ((normalizedReason === 'other' || normalizedReason === 'other_justified') && cleanNotes.length < 5) {
      return {
        allowed: false,
        statusCode: 400,
        code: 'NOTES_REQUIRED',
        requiresFiscalClarification: false,
        message: 'La descripción es obligatoria cuando se selecciona «Otros motivos» (mínimo 5 caracteres).'
      };
    }
    const reasonLabel = isDeferredReason
      ? DEFERRED_REASONS[normalizedReason]
      : `${NON_BILLABLE_REASONS[normalizedReason]} · Pendiente de aclaración fiscal`;
    return {
      allowed: true,
      normalizedReason,
      reasonLabel
    };
  }

  if (classification === BOOKING_CLASSIFICATIONS.NON_BILLABLE) {
    if (!Object.prototype.hasOwnProperty.call(NON_BILLABLE_REASONS, normalizedReason)) {
      return {
        allowed: false,
        statusCode: 400,
        code: 'INVALID_REASON',
        requiresFiscalClarification: false,
        message: 'Selecciona un motivo válido para marcar la reserva como no facturable.'
      };
    }

    if (normalizedReason === 'other_justified' && cleanNotes.length < 5) {
      return {
        allowed: false,
        statusCode: 400,
        code: 'NOTES_REQUIRED',
        requiresFiscalClarification: false,
        message: 'La descripción es obligatoria cuando se selecciona «Otros motivos» (mínimo 5 caracteres).'
      };
    }

    // 1. Cualquier cobro efectivo del cliente impide la exclusión directa: requiere aclaración fiscal
    if (collected > 0) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'REQUIRES_FISCAL_CLARIFICATION',
        requiresFiscalClarification: true,
        message:
          'Esta reserva tiene cobros efectivos registrados. No puede excluirse directamente como no facturable; regístrala como «Pendiente de aclaración fiscal» para conservar su importe y trazabilidad.'
      };
    }

    // 2. Reembolso de gastos con importe económico: permanece pendiente de aclaración fiscal
    if (normalizedReason === 'expense_reimbursement' && total > 0) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'REQUIRES_FISCAL_CLARIFICATION',
        requiresFiscalClarification: true,
        message:
          'Un reembolso de gastos con importe económico requiere revisión fiscal previa. Regístralo como «Pendiente de aclaración fiscal» para conservar su importe en los controles fiscales.'
      };
    }

    // 3. Otros motivos con importe positivo: proteger frente a exclusión injustificada de ingresos
    if (normalizedReason === 'other_justified' && total > 0) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'REQUIRES_FISCAL_CLARIFICATION',
        requiresFiscalClarification: true,
        message:
          'Una reserva con importe positivo y motivo genérico no puede excluirse directamente como no facturable. Regístrala como «Pendiente de aclaración fiscal».'
      };
    }

    // 4. Canal comercial OTA (Booking / Airbnb) con importe positivo: solo cancelada o duplicada/errónea sin cobros
    if (
      isCommercialOta &&
      total > 0 &&
      (normalizedReason === 'owner_personal_use' || normalizedReason === 'friends_family_free')
    ) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'REQUIRES_FISCAL_CLARIFICATION',
        requiresFiscalClarification: true,
        message:
          'Una reserva comercial de plataforma con importe positivo no puede excluirse directamente por uso propio o cesión gratuita. Regístrala como «Pendiente de aclaración fiscal».'
      };
    }

    return {
      allowed: true,
      normalizedReason,
      reasonLabel: NON_BILLABLE_REASONS[normalizedReason]
    };
  }

  return {
    allowed: false,
    statusCode: 400,
    code: 'INVALID_CLASSIFICATION',
    requiresFiscalClarification: false,
    message: 'Clasificación no válida (debe ser normal, deferred o non_billable).'
  };
}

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
    .select('id, house_id, channel_id, guest_name, total_amount, deposit')
    .eq('id', bookingId)
    .maybeSingle();

  if (bErr) throw new Error(`Error al consultar la reserva: ${bErr.message}`);
  if (!booking) throw httpError(404, 'La reserva indicada no existe.');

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

  const notes = cleanStr(payload.notes, 600);
  const rawCode = String(payload.reasonCode || '').trim();
  const eligibility = evaluateBookingClassificationEligibility({
    classification,
    reasonCode: rawCode,
    bookingTotal,
    grossCollectedCents,
    channelId: booking.channel_id,
    hasIssuedDocs,
    notes
  });

  if (!eligibility.allowed) {
    throw httpError(eligibility.statusCode, eligibility.message, eligibility.code);
  }

  let reasonCode = eligibility.normalizedReason || null;
  let reasonLabel = eligibility.reasonLabel || null;
  let reviewDate = null;

  if (classification === BOOKING_CLASSIFICATIONS.DEFERRED && payload.reviewDate) {
    const rd = String(payload.reviewDate).trim();
    if (!DATE_RE.test(rd)) {
      throw httpError(400, 'La fecha prevista de revisión debe tener formato AAAA-MM-DD.');
    }
    reviewDate = rd;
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
