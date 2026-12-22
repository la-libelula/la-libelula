import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKING_CLASSIFICATIONS,
  NON_BILLABLE_REASONS,
  evaluateBookingClassificationEligibility
} from '../lib/server/invoicing/bookingClassificationsService.js';

test('F6.4.5 — Existen los 6 motivos obligatorios de clasificación', () => {
  assert.equal(NON_BILLABLE_REASONS.owner_personal_use, 'Uso propio de la vivienda');
  assert.equal(NON_BILLABLE_REASONS.friends_family_free, 'Cesión gratuita a familiares o amigos');
  assert.equal(NON_BILLABLE_REASONS.expense_reimbursement, 'Reembolso de gastos justificados');
  assert.equal(NON_BILLABLE_REASONS.cancelled_booking, 'Reserva cancelada');
  assert.equal(NON_BILLABLE_REASONS.duplicate_or_erroneous, 'Reserva duplicada o errónea');
  assert.equal(NON_BILLABLE_REASONS.other_justified, 'Otros motivos');
});

test('F6.4.5 Prueba 1 — Cesión gratuita sin cobros permitida como no facturable', () => {
  const res = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'friends_family_free',
    bookingTotal: 0,
    grossCollectedCents: 0,
    channelId: 'manual',
    hasIssuedDocs: false,
    notes: 'Estancia familiar sin contraprestación'
  });
  assert.equal(res.allowed, true);
  assert.equal(res.normalizedReason, 'friends_family_free');
  assert.equal(res.reasonLabel, 'Cesión gratuita a familiares o amigos');
});

test('F6.4.5 Prueba 2 — Reserva cancelada sin cobros permitida como no facturable aunque tenga importe o señal solicitada', () => {
  const res = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'cancelled_booking',
    bookingTotal: 550,
    grossCollectedCents: 0,
    channelId: 'web',
    hasIssuedDocs: false,
    notes: 'Cancelada por el huésped sin cobro ni penalización'
  });
  assert.equal(res.allowed, true);
  assert.equal(res.normalizedReason, 'cancelled_booking');
  assert.equal(res.reasonLabel, 'Reserva cancelada');
});

test('F6.4.5 — Reserva duplicada o errónea sin cobros permitida como no facturable', () => {
  const res = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'duplicate_or_erroneous',
    bookingTotal: 420,
    grossCollectedCents: 0,
    channelId: 'booking',
    hasIssuedDocs: false,
    notes: ''
  });
  assert.equal(res.allowed, true);
  assert.equal(res.normalizedReason, 'duplicate_or_erroneous');
});

test('F6.4.5 Prueba 3 — Operación de 200 € por reembolso de gastos no se excluye directamente y se registra pendiente de aclaración fiscal', () => {
  const direct = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'expense_reimbursement',
    bookingTotal: 200,
    grossCollectedCents: 0,
    channelId: 'manual',
    hasIssuedDocs: false,
    notes: 'Reembolso de 200 € de limpieza/suministros'
  });
  assert.equal(direct.allowed, false);
  assert.equal(direct.statusCode, 409);
  assert.equal(direct.code, 'REQUIRES_FISCAL_CLARIFICATION');
  assert.equal(direct.requiresFiscalClarification, true);

  const deferred = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.DEFERRED,
    reasonCode: 'expense_reimbursement',
    bookingTotal: 200,
    grossCollectedCents: 0,
    channelId: 'manual',
    hasIssuedDocs: false,
    notes: 'Reembolso de 200 € pendiente de criterio fiscal'
  });
  assert.equal(deferred.allowed, true);
  assert.equal(deferred.normalizedReason, 'expense_reimbursement');
  assert.match(deferred.reasonLabel, /Reembolso de gastos justificados/);
  assert.match(deferred.reasonLabel, /Pendiente de aclaración fiscal/);
});

test('F6.4.5 Prueba 4 — Protección frente a exclusión injustificada de ingresos comerciales o cobros efectivos', () => {
  // Cobro efectivo registrado -> bloqueado como no facturable
  const withPayment = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'cancelled_booking',
    bookingTotal: 550,
    grossCollectedCents: 5000,
    channelId: 'web',
    hasIssuedDocs: false,
    notes: 'Señal retenida'
  });
  assert.equal(withPayment.allowed, false);
  assert.equal(withPayment.code, 'REQUIRES_FISCAL_CLARIFICATION');

  // Canal comercial OTA (Booking) con importe positivo marcado como uso propio -> bloqueado
  const otaPersonal = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'owner_personal_use',
    bookingTotal: 600,
    grossCollectedCents: 0,
    channelId: 'booking',
    hasIssuedDocs: false,
    notes: 'Intento de exclusión'
  });
  assert.equal(otaPersonal.allowed, false);
  assert.equal(otaPersonal.code, 'REQUIRES_FISCAL_CLARIFICATION');

  // Otros motivos con importe positivo -> bloqueado como no facturable directo
  const otherPositive = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'other_justified',
    bookingTotal: 300,
    grossCollectedCents: 0,
    channelId: 'manual',
    hasIssuedDocs: false,
    notes: 'Motivo genérico de prueba'
  });
  assert.equal(otherPositive.allowed, false);
  assert.equal(otherPositive.code, 'REQUIRES_FISCAL_CLARIFICATION');
});

test('F6.4.5 — Otros motivos exige descripción obligatoria (mín. 5 caracteres)', () => {
  const shortNotes = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NON_BILLABLE,
    reasonCode: 'other_justified',
    bookingTotal: 0,
    grossCollectedCents: 0,
    channelId: 'manual',
    hasIssuedDocs: false,
    notes: 'abc'
  });
  assert.equal(shortNotes.allowed, false);
  assert.equal(shortNotes.code, 'NOTES_REQUIRED');
});

test('F6.4.5 — Nunca permite ocultar reservas con facturas emitidas y permite recuperación a normal', () => {
  const issuedBlocked = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.DEFERRED,
    reasonCode: 'fiscal_clarification',
    bookingTotal: 550,
    grossCollectedCents: 55000,
    channelId: 'web',
    hasIssuedDocs: true,
    notes: 'Con factura'
  });
  assert.equal(issuedBlocked.allowed, false);
  assert.equal(issuedBlocked.code, 'HAS_ISSUED_DOCUMENTS');

  const recover = evaluateBookingClassificationEligibility({
    classification: BOOKING_CLASSIFICATIONS.NORMAL,
    reasonCode: '',
    bookingTotal: 550,
    grossCollectedCents: 0,
    channelId: 'web',
    hasIssuedDocs: false,
    notes: ''
  });
  assert.equal(recover.allowed, true);
});
