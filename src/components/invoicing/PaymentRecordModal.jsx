import React, { useState, useRef } from 'react';
import { X, Wallet, PlusCircle, RotateCcw, AlertTriangle, CheckCircle2, FileText } from 'lucide-react';
import { formatCurrencyES, formatDateES, formatDateTimeES, getBookingEconomicSummary } from '../../utils/invoicingCalculator';
import { recordPaymentApi, reversePaymentApi } from '../../services/invoicingApi';

const HOUSE_COLORS = {
  gredos: { primary: '#1a3c28', soft: '#f0fdf4' },
  valles: { primary: '#8b5a2b', soft: '#fdf8f3' }
};

const PAYMENT_METHODS = [
  { value: 'bizum', label: 'Bizum' },
  { value: 'bank_transfer', label: 'Transferencia bancaria' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'cash', label: 'Efectivo' },
  { value: 'platform', label: 'Plataforma de reservas' },
  { value: 'other', label: 'Otra' }
];

const PaymentRecordModal = ({ isOpen, booking, houseName, onClose, onPaymentsChanged, onOpenInvoicing = null }) => {
  const todayISO = new Date().toISOString().split('T')[0];
  const [amount, setAmount] = useState('');
  const [quickMode, setQuickMode] = useState('custom'); // 'deposit' | 'remaining' | 'custom'
  const [paymentDate, setPaymentDate] = useState(todayISO);
  const [paymentMethod, setPaymentMethod] = useState('bizum');
  const [paymentScope, setPaymentScope] = useState('gross_customer');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [reversingId, setReversingId] = useState(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [showAdvanceHint, setShowAdvanceHint] = useState(false);
  const submitLockRef = useRef(false);
  const idempotencyRef = useRef({ fp: '', key: '' });

  if (!isOpen || !booking) return null;

  const theme = HOUSE_COLORS[booking.houseId] || HOUSE_COLORS.gredos;
  const payments = Array.isArray(booking.payments) ? booking.payments : [];
  const econ = getBookingEconomicSummary(booking);
  const totalCollected = Number(booking.totalCollected || 0);
  const totalAmount = Number(booking.totalAmount || 0);
  const requestedDeposit = Number(booking.deposit || 0);
  const pendingDeposit = Math.max(0, Number((requestedDeposit - totalCollected).toFixed(2)));
  const pendingToCollect = Math.max(0, Number((totalAmount - totalCollected).toFixed(2)));

  const selectQuickOption = (mode) => {
    setQuickMode(mode);
    setPaymentScope('gross_customer');
    setError('');
    if (mode === 'deposit' && pendingDeposit > 0) {
      setAmount(String(pendingDeposit));
      if (!notes.trim()) setNotes('Señal recibida del cliente');
    } else if (mode === 'remaining' && pendingToCollect > 0) {
      setAmount(String(pendingToCollect));
      if (!notes.trim()) setNotes('Cobro importe restante de la estancia');
    } else {
      setAmount('');
    }
  };

  const resolvePaymentIdemKey = (fpObj) => {
    const fp = JSON.stringify(fpObj);
    if (idempotencyRef.current.fp === fp && idempotencyRef.current.key) {
      return idempotencyRef.current.key;
    }
    const rnd =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const nextKey = `pay-${rnd}`;
    idempotencyRef.current = { fp, key: nextKey };
    return nextKey;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting || submitLockRef.current) return;
    setError('');
    setSuccessMsg('');
    setShowAdvanceHint(false);

    const parsed = Number(String(amount).replace(',', '.').trim());
    if (!amount.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setError('Introduce un importe recibido válido mayor que 0.');
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const payloadToSend = {
        bookingId: booking.id,
        amount: parsed,
        paymentDate,
        paymentMethod,
        paymentScope,
        notes: notes.trim()
      };
      const idempotencyKey = resolvePaymentIdemKey(payloadToSend);
      await recordPaymentApi({ ...payloadToSend, idempotencyKey });
      idempotencyRef.current = { fp: '', key: '' };
      setAmount('');
      setNotes('');
      setQuickMode('custom');
      setSuccessMsg('Cobro registrado correctamente.');
      if (!econ.isPlatformChannel && paymentScope === 'gross_customer' && totalCollected + parsed < totalAmount - 0.009) {
        setShowAdvanceHint(true);
      }
      await onPaymentsChanged?.();
    } catch (err) {
      setError(err?.message || 'No se pudo registrar el cobro.');
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  };

  const handleReverse = async (payment) => {
    if (reversingId) return;
    setError('');
    setSuccessMsg('');
    setReversingId(payment.id);
    try {
      await reversePaymentApi(
        payment.id,
        `Movimiento compensatorio sobre cobro del ${formatDateES(payment.paymentDate)}`
      );
      setSuccessMsg('Movimiento compensatorio registrado (historial conservado).');
      await onPaymentsChanged?.();
    } catch (err) {
      setError(err?.message || 'No se pudo revertir el cobro.');
    } finally {
      setReversingId(null);
    }
  };

  const inputStyle = {
    width: '100%',
    padding: '0.5rem 0.68rem',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--color-border)',
    fontSize: '0.85rem',
    backgroundColor: 'white',
    color: 'var(--color-text)'
  };

  const labelStyle = {
    display: 'block',
    fontSize: '0.76rem',
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    marginBottom: '0.25rem'
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 31, 19, 0.65)',
        backdropFilter: 'blur(3px)',
        zIndex: 2100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.75rem',
        overflowY: 'auto'
      }}
      onClick={onClose}
      data-testid="payment-record-modal"
    >
      <div
        style={{
          backgroundColor: 'var(--color-surface)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-premium)',
          width: '100%',
          maxWidth: '680px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera */}
        <div
          style={{
            padding: '0.9rem 1.15rem',
            backgroundColor: theme.primary,
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <Wallet size={18} color="var(--color-accent)" />
            <div>
              <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: 'white' }}>
                Registro de cobros · {booking.guestName}
              </h3>
              <div style={{ fontSize: '0.75rem', opacity: 0.9 }}>
                {houseName} · Ref. {booking.reference} · {formatDateES(booking.checkIn)} a {formatDateES(booking.checkOut)}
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
              padding: '0.35rem',
              cursor: 'pointer',
              display: 'inline-flex'
            }}
          >
            <X size={17} />
          </button>
        </div>

        {/* Contenido */}
        <div style={{ padding: '1rem 1.15rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Resumen económico de cobros */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
              gap: '0.55rem',
              backgroundColor: theme.soft,
              border: `1px solid ${theme.primary}33`,
              borderRadius: 'var(--radius-sm)',
              padding: '0.7rem 0.85rem',
              fontSize: '0.8rem'
            }}
          >
            <div>
              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                {econ.isPlatformChannel ? 'Bruto alojamiento (factura)' : 'Total reserva'}
              </div>
              <strong className="inv-money" style={{ fontSize: '0.98rem' }}>
                {formatCurrencyES(booking.totalAmount)}
              </strong>
            </div>
            {econ.isPlatformChannel ? (
              <>
                <div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                    Comisión plataforma
                  </div>
                  <strong className="inv-money" style={{ fontSize: '0.98rem', color: '#9a3412' }}>
                    {formatCurrencyES(econ.channelCommission)}
                    {econ.commissionRatePct > 0 ? ` (${econ.commissionRatePct}%)` : ''}
                  </strong>
                </div>
                <div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                    Liquidación neta
                  </div>
                  <strong className="inv-money" style={{ fontSize: '0.98rem', color: '#0369a1' }}>
                    {formatCurrencyES(econ.netIncome)}
                  </strong>
                  {econ.platformPayoutDate && (
                    <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)' }}>
                      Recibida: {formatDateES(econ.platformPayoutDate)}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div>
                <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                  Anticipo solicitado
                </div>
                <strong className="inv-money" style={{ fontSize: '0.98rem' }}>
                  {formatCurrencyES(booking.deposit)}
                </strong>
              </div>
            )}
            <div>
              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                Total cobrado
              </div>
              <strong className="inv-money" style={{ fontSize: '0.98rem', color: '#166534' }}>
                {formatCurrencyES(booking.totalCollected || 0)}
              </strong>
            </div>
            <div>
              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                Pendiente de cobrar
              </div>
              <strong className="inv-money" style={{ fontSize: '0.98rem', color: '#92400e' }}>
                {formatCurrencyES(booking.pendingToCollect ?? booking.totalAmount)}
              </strong>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              style={{
                backgroundColor: '#fef2f2',
                border: '1px solid #fca5a5',
                borderRadius: 'var(--radius-sm)',
                padding: '0.6rem 0.8rem',
                color: '#991b1b',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
            >
              <AlertTriangle size={15} /> {error}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              style={{
                backgroundColor: '#ecfdf5',
                border: '1px solid #6ee7b7',
                borderRadius: 'var(--radius-sm)',
                padding: '0.6rem 0.8rem',
                color: '#065f46',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'flex',
                flexDirection: 'column',
                gap: '0.35rem'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <CheckCircle2 size={15} /> {successMsg}
              </div>
              {showAdvanceHint && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', fontSize: '0.76rem', color: '#047857' }}>
                  <span>Anticipo registrado: revisa si corresponde emitir factura de anticipo.</span>
                  {onOpenInvoicing && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose?.();
                        onOpenInvoicing();
                      }}
                      style={{
                        padding: '0.25rem 0.6rem',
                        borderRadius: '6px',
                        border: '1px solid #059669',
                        backgroundColor: 'white',
                        color: '#065f46',
                        fontWeight: 700,
                        fontSize: '0.74rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem'
                      }}
                    >
                      <FileText size={12} /> Preparar factura
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Formulario nuevo cobro */}
          <form
            onSubmit={handleSubmit}
            style={{
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              padding: '0.9rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.88rem', color: theme.primary }}>
              Nuevo cobro recibido
            </div>

            {/* 3 opciones rápidas de cobro (F6.3.4) */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }} data-testid="quick-payment-options">
              {pendingDeposit > 0 && (
                <button
                  type="button"
                  data-testid="quick-pay-deposit-btn"
                  onClick={() => selectQuickOption('deposit')}
                  style={{
                    padding: '0.34rem 0.7rem',
                    borderRadius: '999px',
                    border: quickMode === 'deposit' ? `2px solid ${theme.primary}` : '1px solid var(--color-border)',
                    backgroundColor: quickMode === 'deposit' ? theme.soft : 'white',
                    color: quickMode === 'deposit' ? theme.primary : 'var(--color-text)',
                    fontWeight: 600,
                    fontSize: '0.76rem',
                    cursor: 'pointer'
                  }}
                >
                  Cobrar señal pendiente ({formatCurrencyES(pendingDeposit)})
                </button>
              )}
              {pendingToCollect > 0 && (
                <button
                  type="button"
                  data-testid="quick-pay-remaining-btn"
                  onClick={() => selectQuickOption('remaining')}
                  style={{
                    padding: '0.34rem 0.7rem',
                    borderRadius: '999px',
                    border: quickMode === 'remaining' ? `2px solid ${theme.primary}` : '1px solid var(--color-border)',
                    backgroundColor: quickMode === 'remaining' ? theme.soft : 'white',
                    color: quickMode === 'remaining' ? theme.primary : 'var(--color-text)',
                    fontWeight: 600,
                    fontSize: '0.76rem',
                    cursor: 'pointer'
                  }}
                >
                  Cobrar importe restante ({formatCurrencyES(pendingToCollect)})
                </button>
              )}
              <button
                type="button"
                data-testid="quick-pay-custom-btn"
                onClick={() => selectQuickOption('custom')}
                style={{
                  padding: '0.34rem 0.7rem',
                  borderRadius: '999px',
                  border: quickMode === 'custom' ? `2px solid ${theme.primary}` : '1px solid var(--color-border)',
                  backgroundColor: quickMode === 'custom' ? theme.soft : 'white',
                  color: quickMode === 'custom' ? theme.primary : 'var(--color-text)',
                  fontWeight: 600,
                  fontSize: '0.76rem',
                  cursor: 'pointer'
                }}
              >
                Otro importe
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.7rem' }}>
              <div>
                <label style={labelStyle} htmlFor="pay-amount">
                  Importe recibido (€) <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <input
                  id="pay-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="0,00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  data-testid="payment-amount-input"
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle} htmlFor="pay-date">
                  {paymentScope === 'platform_net_payout'
                    ? 'Fecha de liquidación bancaria de plataforma'
                    : 'Fecha efectiva de cobro del cliente'}
                </label>
                <input
                  id="pay-date"
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  data-testid="payment-date-input"
                  style={inputStyle}
                />
                <div style={{ fontSize: '0.69rem', color: 'var(--color-text-muted)', marginTop: '0.18rem' }}>
                  Confirma que corresponde a la fecha real del cobro.
                </div>
              </div>

              <div>
                <label style={labelStyle} htmlFor="pay-method">Forma de pago</label>
                <select
                  id="pay-method"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  data-testid="payment-method-select"
                  style={inputStyle}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label style={labelStyle} htmlFor="pay-scope">Tipo de importe</label>
              <select
                id="pay-scope"
                value={paymentScope}
                onChange={(e) => setPaymentScope(e.target.value)}
                data-testid="payment-scope-select"
                style={inputStyle}
              >
                <option value="gross_customer">Cobro bruto del cliente (computa para anticipos y total cobrado)</option>
                <option value="platform_net_payout">Liquidación neta de plataforma Booking/Airbnb (solo control interno, no sustituye el bruto)</option>
              </select>
            </div>

            <div>
              <label style={labelStyle} htmlFor="pay-notes">Observaciones (opcional)</label>
              <input
                id="pay-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej.: Anticipo recibido por Bizum / Transferencia recibida en cuenta"
                data-testid="payment-notes-input"
                style={inputStyle}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="submit"
                disabled={submitting}
                data-testid="submit-payment-btn"
                style={{
                  padding: '0.52rem 1rem',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  backgroundColor: theme.primary,
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.83rem',
                  cursor: submitting ? 'not-allowed' : 'pointer',
                  opacity: submitting ? 0.65 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem'
                }}
              >
                <PlusCircle size={15} /> {submitting ? 'Registrando...' : 'Registrar cobro'}
              </button>
            </div>
          </form>

          {/* Historial de movimientos */}
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--color-text)', marginBottom: '0.45rem' }}>
              Historial de cobros de esta reserva ({payments.length})
            </div>
            {payments.length === 0 ? (
              <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', padding: '0.9rem', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-sm)', textAlign: 'center' }}>
                Todavía no hay cobros registrados. El anticipo solicitado en la reserva no se considera recibido hasta que lo registres aquí.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                {payments.map((p) => {
                  const isReversal = p.movementType === 'reversal';
                  const isPlatformNet = p.paymentScope === 'platform_net_payout';
                  const canReverse =
                    p.movementType === 'payment' && !p.isReversed && !p.invoicedDocumentId;
                  return (
                    <div
                      key={p.id}
                      style={{
                        border: '1px solid var(--color-border)',
                        borderLeft: `4px solid ${isReversal ? '#dc2626' : isPlatformNet ? '#64748b' : '#16a34a'}`,
                        borderRadius: 'var(--radius-sm)',
                        padding: '0.6rem 0.8rem',
                        backgroundColor: p.isReversed ? '#f8fafc' : 'white',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.6rem',
                        flexWrap: 'wrap'
                      }}
                    >
                      <div style={{ flex: 1, minWidth: '180px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', fontSize: '0.84rem' }}>
                          <strong className="inv-money" style={{ color: isReversal ? '#991b1b' : '#166534' }}>
                            {formatCurrencyES(p.amount)}
                          </strong>
                          <span>· {p.paymentMethodLabel}</span>
                          <span style={{ color: 'var(--color-text-muted)', fontSize: '0.77rem' }}>
                            ({formatDateES(p.paymentDate)})
                          </span>
                          {isReversal && (
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, backgroundColor: '#fee2e2', color: '#991b1b', padding: '1px 7px', borderRadius: '999px' }}>
                              Compensatorio
                            </span>
                          )}
                          {p.isReversed && (
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, backgroundColor: '#e2e8f0', color: '#475569', padding: '1px 7px', borderRadius: '999px' }}>
                              Revertido
                            </span>
                          )}
                          {isPlatformNet && (
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, backgroundColor: '#f1f5f9', color: '#475569', padding: '1px 7px', borderRadius: '999px' }}>
                              Liquidación neta plataforma
                            </span>
                          )}
                          {p.invoicedDocumentNumber && (
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, backgroundColor: '#dcfce7', color: '#166534', padding: '1px 7px', borderRadius: '999px' }}>
                              Facturado en {p.invoicedDocumentNumber}
                            </span>
                          )}
                        </div>
                        {p.notes && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.18rem' }}>
                            {p.notes}
                          </div>
                        )}
                        {p.invoicedDocumentNumber && (
                          <div
                            style={{
                              fontSize: '0.73rem',
                              color: '#92400e',
                              backgroundColor: '#fffbeb',
                              border: '1px solid #fde68a',
                              borderRadius: '6px',
                              padding: '0.32rem 0.55rem',
                              marginTop: '0.3rem',
                              lineHeight: 1.35
                            }}
                            data-testid={`payment-invoiced-notice-${p.id}`}
                          >
                            Este cobro ya está vinculado a la factura <strong>{p.invoicedDocumentNumber}</strong> y no puede revertirse directamente sin alterar la coherencia fiscal. Para devolver o ajustar este anticipo, regularízalo emitiendo una <strong>factura rectificativa</strong> desde <em>Emitidas</em>.
                          </div>
                        )}
                        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', marginTop: '0.12rem' }}>
                          Registrado: {formatDateTimeES(p.createdAt)}
                        </div>
                      </div>

                      {canReverse && (
                        <button
                          type="button"
                          onClick={() => handleReverse(p)}
                          disabled={reversingId === p.id}
                          data-testid={`reverse-payment-${p.id}`}
                          style={{
                            padding: '0.38rem 0.68rem',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid #fca5a5',
                            backgroundColor: '#fef2f2',
                            color: '#991b1b',
                            fontWeight: 600,
                            fontSize: '0.75rem',
                            cursor: reversingId === p.id ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem'
                          }}
                        >
                          <RotateCcw size={13} /> {reversingId === p.id ? 'Revirtiendo...' : 'Revertir'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default PaymentRecordModal;
