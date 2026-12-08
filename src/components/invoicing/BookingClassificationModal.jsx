import React, { useState, useEffect } from 'react';
import { X, Clock, Ban, AlertTriangle, Info } from 'lucide-react';
import { formatCurrencyES, formatDateES } from '../../utils/invoicingCalculator';
import { setBookingClassificationApi } from '../../services/invoicingApi';

const DEFERRED_OPTIONS = [
  { value: 'fiscal_clarification', label: 'Pendiente de aclaración fiscal' },
  { value: 'awaiting_customer_data', label: 'Esperando datos fiscales del cliente' },
  { value: 'awaiting_payment_confirmation', label: 'Esperando confirmación de cobro' },
  { value: 'other', label: 'Otro motivo' }
];

const NON_BILLABLE_OPTIONS = [
  { value: 'friends_family_free', label: 'Estancia gratuita de amigos o familiares' },
  { value: 'owner_personal_use', label: 'Uso personal de la vivienda' },
  { value: 'cancelled_no_payment', label: 'Reserva cancelada sin cobro' },
  { value: 'other_justified', label: 'Otro motivo justificado' }
];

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

  if (!isOpen || !booking) return null;

  const isNonBillable = activeMode === 'non_billable';
  const hasEconomicActivity =
    Number(booking.totalAmount || 0) > 0 ||
    Number(booking.totalCollected || 0) > 0 ||
    Number(booking.deposit || 0) > 0 ||
    Number(booking.invoicingState?.invoicedAmount || 0) > 0;
  const hasIssuedInvoices = Number(booking.invoicingState?.invoicedAmount || 0) > 0;

  const handleSwitchToDeferredFiscal = () => {
    setActiveMode('deferred');
    setReasonCode('fiscal_clarification');
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    if (isNonBillable) {
      if (hasEconomicActivity) {
        setError(
          'Esta reserva tiene importes o cobros registrados. Utiliza «Aplazar por aclaración fiscal» en lugar de marcarla como no facturable.'
        );
        return;
      }
      if (notes.trim().length < 5) {
        setError('Las observaciones son obligatorias para justificar una estancia no facturable (mínimo 5 caracteres).');
        return;
      }
    }

    setSubmitting(true);
    try {
      await setBookingClassificationApi({
        bookingId: booking.id,
        classification: activeMode,
        reasonCode,
        reviewDate: !isNonBillable && reviewDate ? reviewDate : null,
        notes: notes.trim()
      });
      await onSaved?.(activeMode);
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
          maxWidth: '520px',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '0.88rem 1.1rem',
            backgroundColor: isNonBillable ? '#475569' : '#92400e',
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.6rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {isNonBillable ? <Ban size={18} /> : <Clock size={18} />}
            <div>
              <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: 'white' }}>
                {isNonBillable ? 'Marcar como no facturable' : 'Aplazar facturación'}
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

          {isNonBillable && !hasIssuedInvoices && hasEconomicActivity && (
            <div
              role="alert"
              data-testid="non-billable-economic-block"
              style={{
                backgroundColor: '#fffbeb',
                border: '1.5px solid #f59e0b',
                borderRadius: 'var(--radius-sm)',
                padding: '0.72rem 0.85rem',
                color: '#92400e',
                fontSize: '0.81rem',
                lineHeight: 1.42,
                display: 'flex',
                flexDirection: 'column',
                gap: '0.55rem'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem' }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  Esta reserva registra importes positivos, anticipo solicitado o cobros efectivos. No puede excluirse directamente como no facturable sin aclarar su tratamiento fiscal.
                </span>
              </div>
              <div>
                <button
                  type="button"
                  onClick={handleSwitchToDeferredFiscal}
                  data-testid="switch-to-deferred-fiscal-btn"
                  style={{
                    padding: '0.42rem 0.78rem',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    backgroundColor: '#92400e',
                    color: 'white',
                    fontWeight: 700,
                    fontSize: '0.78rem',
                    cursor: 'pointer'
                  }}
                >
                  Aplazar por aclaración fiscal
                </button>
              </div>
            </div>
          )}

          {!isNonBillable && (
            <div
              style={{
                backgroundColor: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: 'var(--radius-sm)',
                padding: '0.55rem 0.75rem',
                fontSize: '0.77rem',
                color: '#334155',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.45rem'
              }}
            >
              <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                Aparta temporalmente la reserva del listado habitual, pero su importe sigue contabilizándose como <strong>pendiente de facturar</strong> y puedes recuperarla en cualquier momento.
              </span>
            </div>
          )}

          {isNonBillable && !hasEconomicActivity && (
            <div
              style={{
                backgroundColor: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: 'var(--radius-sm)',
                padding: '0.55rem 0.75rem',
                fontSize: '0.76rem',
                color: '#334155',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.45rem'
              }}
            >
              <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                Esta clasificación administrativa no determina por sí sola el tratamiento fiscal de la estancia. Podrás consultarla y recuperar su facturación en cualquier momento.
              </span>
            </div>
          )}

          {(!isNonBillable || !hasEconomicActivity) && !hasIssuedInvoices && (
            <>
              <div>
                <label style={labelStyle} htmlFor="class-reason">
                  {isNonBillable ? 'Motivo de exclusión' : 'Motivo del aplazamiento'}{' '}
                  <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <select
                  id="class-reason"
                  value={reasonCode}
                  onChange={(e) => setReasonCode(e.target.value)}
                  data-testid="classification-reason-select"
                  style={inputStyle}
                >
                  {(isNonBillable ? NON_BILLABLE_OPTIONS : DEFERRED_OPTIONS).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {!isNonBillable && (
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
                  Observaciones {isNonBillable ? <span style={{ color: '#dc2626' }}>* (obligatorio)</span> : '(opcional)'}
                </label>
                <textarea
                  id="class-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    isNonBillable
                      ? 'Justifica brevemente la clasificación (ej.: estancia familiar sin contraprestación).'
                      : 'Añade una nota de seguimiento si lo deseas.'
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
            {(!isNonBillable || !hasEconomicActivity) && !hasIssuedInvoices && (
              <button
                type="submit"
                disabled={submitting}
                data-testid="classification-submit-btn"
                style={{
                  padding: '0.5rem 0.98rem',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  backgroundColor: isNonBillable ? '#475569' : '#92400e',
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: submitting ? 'not-allowed' : 'pointer',
                  opacity: submitting ? 0.65 : 1
                }}
              >
                {submitting
                  ? 'Guardando...'
                  : isNonBillable
                    ? 'Confirmar no facturable'
                    : 'Confirmar aplazamiento'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default BookingClassificationModal;
