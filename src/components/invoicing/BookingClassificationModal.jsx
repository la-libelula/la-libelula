import React, { useState, useEffect, useMemo } from 'react';
import { X, Clock, Ban, AlertTriangle, Info } from 'lucide-react';
import { formatCurrencyES, formatDateES } from '../../utils/invoicingCalculator';
import { setBookingClassificationApi } from '../../services/invoicingApi';

const DEFERRED_OPTIONS = [
  { value: 'fiscal_clarification', label: 'Pendiente de aclaración fiscal' },
  { value: 'expense_reimbursement', label: 'Reembolso de gastos justificados (aclaración fiscal)' },
  { value: 'awaiting_customer_data', label: 'Esperando datos fiscales del cliente' },
  { value: 'awaiting_payment_confirmation', label: 'Esperando confirmación de cobro' },
  { value: 'other', label: 'Otros motivos (descripción obligatoria)' }
];

const NON_BILLABLE_OPTIONS = [
  { value: 'owner_personal_use', label: 'Uso propio de la vivienda' },
  { value: 'friends_family_free', label: 'Cesión gratuita a familiares o amigos' },
  { value: 'expense_reimbursement', label: 'Reembolso de gastos justificados' },
  { value: 'cancelled_booking', label: 'Reserva cancelada' },
  { value: 'duplicate_or_erroneous', label: 'Reserva duplicada o errónea' },
  { value: 'other_justified', label: 'Otros motivos (descripción obligatoria)' }
];

const COMMERCIAL_OTA_CHANNELS = new Set(['booking', 'airbnb']);

function evaluateClientClassification(mode, reasonCode, booking) {
  const totalAmount = Number(booking?.totalAmount || 0);
  const totalCollected = Number(booking?.totalCollected || 0);
  const channel = String(booking?.channelId || '').trim().toLowerCase();
  const isCommercialOta = COMMERCIAL_OTA_CHANNELS.has(channel);

  if (mode !== 'non_billable') {
    return { effectiveClassification: 'deferred', requiresFiscalClarification: false, reasonHint: '' };
  }

  if (totalCollected > 0) {
    return {
      effectiveClassification: 'deferred',
      requiresFiscalClarification: true,
      reasonHint:
        'Esta reserva tiene cobros efectivos registrados. Para proteger la trazabilidad fiscal, no se excluye directamente del control fiscal: se registrará como «Pendiente de aclaración fiscal» conservando su importe.'
    };
  }

  if (reasonCode === 'expense_reimbursement' && totalAmount > 0) {
    return {
      effectiveClassification: 'deferred',
      requiresFiscalClarification: true,
      reasonHint:
        'Los reembolsos de gastos con importe económico requieren revisión fiscal previa. Se registrará como «Pendiente de aclaración fiscal» conservando su importe de ' +
        formatCurrencyES(totalAmount) +
        ' en los controles fiscales.'
    };
  }

  if (reasonCode === 'other_justified' && totalAmount > 0) {
    return {
      effectiveClassification: 'deferred',
      requiresFiscalClarification: true,
      reasonHint:
        'Una reserva con importe positivo y motivo genérico no puede excluirse directamente como no facturable. Se registrará como «Pendiente de aclaración fiscal» conservando su importe.'
    };
  }

  if (
    isCommercialOta &&
    totalAmount > 0 &&
    (reasonCode === 'owner_personal_use' || reasonCode === 'friends_family_free')
  ) {
    return {
      effectiveClassification: 'deferred',
      requiresFiscalClarification: true,
      reasonHint:
        'Una reserva procedente de plataforma comercial con importe positivo no puede excluirse directamente por uso propio o cesión gratuita. Se registrará como «Pendiente de aclaración fiscal».'
    };
  }

  return {
    effectiveClassification: 'non_billable',
    requiresFiscalClarification: false,
    reasonHint: ''
  };
}

const BookingClassificationModal = ({ isOpen, mode, booking, houseName, onClose, onSaved }) => {
  const [activeMode, setActiveMode] = useState(mode || 'deferred');
  const [reasonCode, setReasonCode] = useState(
    mode === 'non_billable' ? 'friends_family_free' : 'fiscal_clarification'
  );
  const [reviewDate, setReviewDate] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const nextMode = mode || 'deferred';
    setActiveMode(nextMode);
    setReasonCode(nextMode === 'non_billable' ? 'friends_family_free' : 'fiscal_clarification');
    setReviewDate('');
    setNotes('');
    setError('');
  }, [isOpen, mode, booking?.id]);

  const evaluation = useMemo(
    () => evaluateClientClassification(activeMode, reasonCode, booking),
    [activeMode, reasonCode, booking]
  );

  if (!isOpen || !booking) return null;

  const isNonBillableMode = activeMode === 'non_billable';
  const effectiveIsNonBillable = evaluation.effectiveClassification === 'non_billable';
  const hasIssuedInvoices = Number(booking.invoicingState?.invoicedAmount || 0) > 0;
  const requiresNotes = reasonCode === 'other_justified' || reasonCode === 'other';

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting || hasIssuedInvoices) return;
    setError('');

    if (requiresNotes && notes.trim().length < 5) {
      setError('La descripción es obligatoria cuando se selecciona «Otros motivos» (mínimo 5 caracteres).');
      return;
    }

    setSubmitting(true);
    try {
      await setBookingClassificationApi({
        bookingId: booking.id,
        classification: evaluation.effectiveClassification,
        reasonCode,
        reviewDate: !effectiveIsNonBillable && reviewDate ? reviewDate : null,
        notes: notes.trim()
      });
      await onSaved?.(evaluation.effectiveClassification);
      onClose?.();
    } catch (err) {
      setError(err?.message || 'No se pudo guardar la clasificación.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle = {
    width: '100%',
    padding: '0.52rem 0.7rem',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--color-border)',
    fontSize: '0.86rem',
    backgroundColor: 'white',
    color: 'var(--color-text)'
  };

  const labelStyle = {
    display: 'block',
    fontSize: '0.77rem',
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    marginBottom: '0.26rem'
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 31, 19, 0.62)',
        backdropFilter: 'blur(3px)',
        zIndex: 2150,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.75rem',
        overflowY: 'auto'
      }}
      onClick={onClose}
      data-testid="booking-classification-modal"
    >
      <div
        style={{
          backgroundColor: 'var(--color-surface)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-premium)',
          width: '100%',
          maxWidth: '540px',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '0.88rem 1.1rem',
            backgroundColor: effectiveIsNonBillable ? '#475569' : '#92400e',
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.6rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {effectiveIsNonBillable ? <Ban size={18} /> : <Clock size={18} />}
            <div>
              <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: 'white' }}>
                {isNonBillableMode ? 'Clasificar reserva como no facturable' : 'Pendiente de aclaración fiscal'}
              </h3>
              <div style={{ fontSize: '0.74rem', opacity: 0.9 }}>
                {booking.guestName} · {houseName} · {booking.reference}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            style={{
              background: 'rgba(255,255,255,0.16)',
              border: 'none',
              color: 'white',
              borderRadius: '6px',
              padding: '0.32rem',
              cursor: 'pointer',
              display: 'inline-flex'
            }}
          >
            <X size={16} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ padding: '1rem 1.1rem', display: 'flex', flexDirection: 'column', gap: '0.82rem' }}
        >
          <div
            style={{
              fontSize: '0.8rem',
              backgroundColor: '#f8fafc',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.6rem 0.78rem',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.7rem'
            }}
          >
            <span>
              Estancia: <strong>{formatDateES(booking.checkIn)}</strong> – <strong>{formatDateES(booking.checkOut)}</strong>
            </span>
            <span>
              Importe: <strong className="inv-money">{formatCurrencyES(booking.totalAmount || 0)}</strong>
            </span>
            <span>
              Cobrado: <strong className="inv-money">{formatCurrencyES(booking.totalCollected || 0)}</strong>
            </span>
          </div>

          {hasIssuedInvoices && (
            <div
              role="alert"
              style={{
                backgroundColor: '#fef2f2',
                border: '1px solid #fca5a5',
                borderRadius: 'var(--radius-sm)',
                padding: '0.68rem 0.82rem',
                color: '#991b1b',
                fontSize: '0.81rem',
                lineHeight: 1.4
              }}
            >
              <strong>Reserva con factura emitida:</strong> esta acción no puede utilizarse para anular facturas ya emitidas ni sustituir una factura rectificativa.
            </div>
          )}

          {!hasIssuedInvoices && (
            <>
              <div>
                <label style={labelStyle} htmlFor="class-reason">
                  {isNonBillableMode ? 'Motivo de clasificación' : 'Motivo de aclaración fiscal'}{' '}
                  <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <select
                  id="class-reason"
                  value={reasonCode}
                  onChange={(e) => {
                    setReasonCode(e.target.value);
                    setError('');
                  }}
                  data-testid="classification-reason-select"
                  style={inputStyle}
                >
                  {(isNonBillableMode ? NON_BILLABLE_OPTIONS : DEFERRED_OPTIONS).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {evaluation.requiresFiscalClarification ? (
                <div
                  role="status"
                  data-testid="fiscal-clarification-notice"
                  style={{
                    backgroundColor: '#fffbeb',
                    border: '1.5px solid #f59e0b',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.7rem 0.82rem',
                    color: '#92400e',
                    fontSize: '0.8rem',
                    lineHeight: 1.42,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.45rem'
                  }}
                >
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>{evaluation.reasonHint}</span>
                </div>
              ) : effectiveIsNonBillable ? (
                <div
                  data-testid="non-billable-eligible-notice"
                  style={{
                    backgroundColor: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.58rem 0.75rem',
                    fontSize: '0.77rem',
                    color: '#334155',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.45rem',
                    lineHeight: 1.4
                  }}
                >
                  <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>
                    Se retirará de <strong>Pendientes de facturar</strong> y se descontará del importe pendiente, manteniendo intacta la reserva en el calendario y sus registros económicos. Podrás usar <strong>«Recuperar para facturación»</strong> en cualquier momento.
                  </span>
                </div>
              ) : (
                <div
                  style={{
                    backgroundColor: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.58rem 0.75rem',
                    fontSize: '0.77rem',
                    color: '#334155',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.45rem',
                    lineHeight: 1.4
                  }}
                >
                  <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>
                    La operación quedará en <strong>Pendientes de aclaración fiscal</strong> conservando su importe en los controles fiscales hasta que decidas facturarla o recuperarla.
                  </span>
                </div>
              )}

              {!effectiveIsNonBillable && (
                <div>
                  <label style={labelStyle} htmlFor="class-review-date">
                    Fecha prevista de revisión (opcional)
                  </label>
                  <input
                    id="class-review-date"
                    type="date"
                    value={reviewDate}
                    onChange={(e) => setReviewDate(e.target.value)}
                    data-testid="classification-review-date"
                    style={inputStyle}
                  />
                </div>
              )}

              <div>
                <label style={labelStyle} htmlFor="class-notes">
                  {requiresNotes ? (
                    <>
                      Descripción del motivo <span style={{ color: '#dc2626' }}>* (obligatorio)</span>
                    </>
                  ) : (
                    'Observaciones / justificación (opcional)'
                  )}
                </label>
                <textarea
                  id="class-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    requiresNotes
                      ? 'Describe el motivo de la clasificación (mínimo 5 caracteres).'
                      : 'Añade una nota justificativa o de seguimiento si lo deseas.'
                  }
                  data-testid="classification-notes-input"
                  style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                />
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              style={{
                backgroundColor: '#fef2f2',
                border: '1px solid #fca5a5',
                borderRadius: 'var(--radius-sm)',
                padding: '0.55rem 0.75rem',
                color: '#991b1b',
                fontSize: '0.8rem',
                fontWeight: 600
              }}
            >
              {error}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.2rem' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '0.5rem 0.9rem',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-border)',
                backgroundColor: 'white',
                color: 'var(--color-text)',
                fontWeight: 600,
                fontSize: '0.82rem',
                cursor: 'pointer'
              }}
            >
              Cancelar
            </button>
            {!hasIssuedInvoices && (
              <button
                type="submit"
                disabled={submitting}
                data-testid="classification-submit-btn"
                style={{
                  padding: '0.5rem 0.98rem',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  backgroundColor: effectiveIsNonBillable ? '#475569' : '#92400e',
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: submitting ? 'not-allowed' : 'pointer',
                  opacity: submitting ? 0.65 : 1
                }}
              >
                {submitting
                  ? 'Guardando...'
                  : effectiveIsNonBillable
                    ? 'Confirmar no facturable'
                    : 'Registrar pendiente de aclaración fiscal'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default BookingClassificationModal;
