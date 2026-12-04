import React, { useState, useMemo, useRef } from 'react';
import {
  X,
  FileText,
  Eye,
  Save,
  CheckCircle2,
  AlertTriangle,
  Building2,
  User,
  Calculator,
  ArrowLeft,
  Lock,
  Unlock
} from 'lucide-react';
import { HOUSES, CHANNELS } from '../../utils/constants';
import {
  PRICING_MODES,
  TAX_TREATMENTS,
  INVOICE_KINDS,
  INVOICE_FORMATS,
  calculateInvoiceAmounts,
  getBookingEconomicSummary,
  formatCurrencyES,
  formatDateES,
  buildDefaultInvoiceConcept
} from '../../utils/invoicingCalculator';
import { MOCK_FISCAL_CONFIG_DEFAULT } from '../../data/invoicingMockData';
import InvoiceA4Preview from './InvoiceA4Preview';

const InvoicePrepModal = ({
  isOpen,
  booking,
  initialDraft = null,
  readOnlyPreview = false,
  invoicedAdvanceFromHistory = 0,
  fiscalConfig = MOCK_FISCAL_CONFIG_DEFAULT,
  onClose,
  onSaveDraft,
  onConfirmSimulation
}) => {
  const todayISO = new Date().toISOString().split('T')[0];
  const houseId = initialDraft?.houseId || booking?.houseId || 'gredos';
  const houseObj = HOUSES.find((h) => h.id === houseId) || HOUSES[0];
  const accommodation =
    fiscalConfig?.accommodations?.[houseId] ||
    MOCK_FISCAL_CONFIG_DEFAULT.accommodations[houseId] ||
    MOCK_FISCAL_CONFIG_DEFAULT.accommodations.gredos;
  const channelId = initialDraft?.channelId || booking?.channelId || 'direct';
  const channelObj = CHANNELS.find((c) => c.id === channelId) || { name: channelId };

  const initialAdvance =
    initialDraft?.previouslyInvoicedAdvance !== undefined
      ? Number(initialDraft.previouslyInvoicedAdvance)
      : Number(invoicedAdvanceFromHistory || 0);

  const defaultKind =
    initialDraft?.invoiceKind ||
    (initialAdvance > 0 ? INVOICE_KINDS.FINAL : INVOICE_KINDS.FULL);

  const [showPreview, setShowPreview] = useState(Boolean(readOnlyPreview));
  const [showIssuerEdit, setShowIssuerEdit] = useState(false);

  const [invoiceKind, setInvoiceKind] = useState(defaultKind);
  const [invoiceFormat, setInvoiceFormat] = useState(
    initialDraft?.invoiceFormat || fiscalConfig?.defaults?.invoiceFormat || INVOICE_FORMATS.COMPLETE
  );
  const [pricingMode, setPricingMode] = useState(
    initialDraft?.pricingMode || fiscalConfig?.defaults?.pricingMode || PRICING_MODES.VAT_INCLUDED
  );
  const [taxOption, setTaxOption] = useState(() => {
    if (initialDraft?.taxTreatment === TAX_TREATMENTS.EXEMPT) return 'exempt';
    if (initialDraft?.taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO) return '0';
    if (initialDraft?.vatRate === 21) return '21';
    if (initialDraft?.vatRate === 10) return '10';
    return fiscalConfig?.defaults?.taxOption || '10';
  });
  const [exemptionReason, setExemptionReason] = useState(
    initialDraft?.exemptionReason ||
      'Operación exenta de IVA (pendiente de texto legal definitivo de gestoría).'
  );

  const [amountInput, setAmountInput] = useState(() => {
    if (initialDraft?.amountInput !== undefined) return String(initialDraft.amountInput);
    if (initialDraft?.totalAmount !== undefined) return String(initialDraft.totalAmount);
    if (booking?.totalAmount !== undefined) return String(booking.totalAmount);
    return '0';
  });
  const [isAmountLocked, setIsAmountLocked] = useState(true);

  const [previouslyInvoicedAdvance, setPreviouslyInvoicedAdvance] = useState(String(initialAdvance));

  const checkInVal = initialDraft?.checkIn || booking?.checkIn || '';
  const checkOutVal = initialDraft?.checkOut || booking?.checkOut || '';
  const nightsVal = initialDraft?.nights || booking?.nights || 1;

  // F1-MEJ-002: Proponer fecha actual de emisión y mantener separada la fecha de operación
  const [issueDate, setIssueDate] = useState(initialDraft?.issueDate || todayISO);
  const [operationDate, setOperationDate] = useState(
    initialDraft?.operationDate || checkInVal || todayISO
  );
  const [paymentDate, setPaymentDate] = useState(
    initialDraft?.paymentDate || checkInVal || todayISO
  );

  const [conceptEdited, setConceptEdited] = useState(Boolean(initialDraft?.concept));
  const [concept, setConcept] = useState(
    () =>
      initialDraft?.concept ||
      buildDefaultInvoiceConcept({
        houseName: accommodation.commercialName,
        checkIn: checkInVal,
        checkOut: checkOutVal,
        nights: nightsVal,
        invoiceKind: defaultKind
      })
  );

  const [issuer, setIssuer] = useState(() => ({
    ...MOCK_FISCAL_CONFIG_DEFAULT.issuer,
    ...(fiscalConfig?.issuer || {}),
    ...(initialDraft?.issuer || {})
  }));

  const [customer, setCustomer] = useState(() => ({
    name: initialDraft?.customer?.name ?? booking?.customerDefaults?.name ?? booking?.guestName ?? '',
    taxId: initialDraft?.customer?.taxId ?? booking?.customerDefaults?.taxId ?? '',
    address: initialDraft?.customer?.address ?? booking?.customerDefaults?.address ?? '',
    postalCode: initialDraft?.customer?.postalCode ?? booking?.customerDefaults?.postalCode ?? '',
    city: initialDraft?.customer?.city ?? booking?.customerDefaults?.city ?? '',
    province: initialDraft?.customer?.province ?? booking?.customerDefaults?.province ?? '',
    country: initialDraft?.customer?.country ?? booking?.customerDefaults?.country ?? 'España',
    email: initialDraft?.customer?.email ?? booking?.customerDefaults?.email ?? ''
  }));

  const [validationError, setValidationError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [isConfirming, setIsConfirming] = useState(false);
  const confirmLockRef = useRef(false);

  const econSummary = useMemo(
    () => getBookingEconomicSummary(booking || initialDraft || {}),
    [booking, initialDraft]
  );

  const taxTreatment =
    taxOption === 'exempt'
      ? TAX_TREATMENTS.EXEMPT
      : taxOption === '0'
        ? TAX_TREATMENTS.TAXABLE_ZERO
        : TAX_TREATMENTS.TAXABLE;
  const vatRate = taxOption === '21' ? 21 : taxOption === '10' ? 10 : 0;

  const calc = useMemo(
    () =>
      calculateInvoiceAmounts({
        amount: amountInput,
        pricingMode,
        taxTreatment,
        vatRate,
        invoiceKind,
        previouslyInvoicedAdvance,
        bookingGrossTotal: booking?.totalAmount ?? initialDraft?.totalAmount ?? null
      }),
    [amountInput, pricingMode, taxTreatment, vatRate, invoiceKind, previouslyInvoicedAdvance, booking, initialDraft]
  );

  if (!isOpen) return null;

  const seriesPrefix =
    fiscalConfig?.defaults?.seriesMode === 'shared'
      ? fiscalConfig?.defaults?.seriesShared || 'SIM-2026'
      : accommodation?.seriesPrefix || (houseId === 'valles' ? 'SIM-V2026' : 'SIM-G2026');

  const simRef = initialDraft?.simNumber || `${seriesPrefix}-BORRADOR`;

  const validateBeforeAction = (strictForSim = false) => {
    const errors = {};
    const missingLabels = [];

    if (!calc.valid) {
      errors.amount = calc.error;
      missingLabels.push(calc.error);
    }
    if (!customer.name.trim()) {
      errors.customerName = 'Indica el nombre y apellidos o razón social del receptor.';
      missingLabels.push('Nombre / Razón social');
    }
    if (strictForSim && invoiceFormat === INVOICE_FORMATS.COMPLETE) {
      if (!customer.taxId.trim()) {
        errors.customerTaxId = 'Obligatorio en factura completa (usa un NIF/NIE/CIF ficticio).';
        missingLabels.push('NIF / NIE / CIF');
      }
      if (!customer.address.trim()) {
        errors.customerAddress = 'Obligatorio en factura completa (usa un domicilio ficticio).';
        missingLabels.push('Domicilio');
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setValidationError(
        strictForSim
          ? `No se puede confirmar la simulación. Faltan datos obligatorios: ${missingLabels.join(', ')}.`
          : `Revisa los datos obligatorios: ${missingLabels.join(', ')}.`
      );
      return false;
    }

    setFieldErrors({});
    setValidationError('');
    return true;
  };

  const clearFieldError = (fieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[fieldKey]) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      if (Object.keys(next).length === 0) {
        setValidationError('');
      }
      return next;
    });
  };

  const buildPayload = () => {
    const nowISO = new Date().toISOString();
    return {
      id: initialDraft?.id || `draft-sim-${Date.now()}`,
      bookingId: initialDraft?.bookingId || booking?.id || null,
      bookingReference: initialDraft?.bookingReference || booking?.reference || 'SIN-REF',
      houseId,
      channelId,
      checkIn: checkInVal,
      checkOut: checkOutVal,
      nights: nightsVal,
      invoiceKind,
      invoiceFormat,
      pricingMode,
      taxTreatment,
      vatRate: calc.vatRate,
      exemptionReason: taxTreatment === TAX_TREATMENTS.EXEMPT ? exemptionReason : '',
      concept:
        concept.trim() ||
        buildDefaultInvoiceConcept({
          houseName: accommodation.commercialName,
          checkIn: checkInVal,
          checkOut: checkOutVal,
          nights: nightsVal,
          invoiceKind
        }),
      amountInput: Number(String(amountInput).replace(',', '.')) || 0,
      previouslyInvoicedAdvance: calc.previouslyInvoicedAdvance,
      taxBase: calc.taxBase,
      vatAmount: calc.vatAmount,
      totalAmount: calc.totalAmount,
      remainingAmount: calc.remainingAmount,
      issueDate,
      operationDate,
      paymentDate,
      createdAt: initialDraft?.createdAt || nowISO,
      updatedAt: nowISO,
      customer: { ...customer },
      issuer: { ...issuer }
    };
  };

  const handleSaveDraftClick = () => {
    if (!validateBeforeAction(false)) return;
    onSaveDraft?.(buildPayload());
  };

  const handleConfirmSimClick = () => {
    if (confirmLockRef.current || isConfirming) return;
    if (!validateBeforeAction(true)) return;
    confirmLockRef.current = true;
    setIsConfirming(true);
    onConfirmSimulation?.(buildPayload());
  };

  const inputStyle = {
    width: '100%',
    padding: '0.52rem 0.72rem',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--color-border)',
    fontSize: '0.86rem',
    backgroundColor: 'white',
    color: 'var(--color-text)'
  };

  const getFieldStyle = (fieldKey, locked = false) => {
    if (fieldErrors[fieldKey]) {
      return {
        ...inputStyle,
        border: '1.5px solid #dc2626',
        backgroundColor: '#fef2f2'
      };
    }
    if (locked) {
      return {
        ...inputStyle,
        backgroundColor: '#f8fafc',
        color: 'var(--color-text-muted)',
        cursor: 'not-allowed'
      };
    }
    return inputStyle;
  };

  const labelStyle = {
    display: 'block',
    fontSize: '0.77rem',
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    marginBottom: '0.28rem'
  };

  const headerBg = accommodation?.primaryColor || 'var(--color-primary)';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 31, 19, 0.65)',
        backdropFilter: 'blur(3px)',
        zIndex: 2000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.75rem',
        overflowY: 'auto'
      }}
      onClick={onClose}
      data-testid="invoice-prep-modal"
    >
      <div
        style={{
          backgroundColor: 'var(--color-surface)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-premium)',
          width: '100%',
          maxWidth: '860px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '0.9rem 1.2rem',
            borderBottom: '1px solid var(--color-border)',
            backgroundColor: headerBg,
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <FileText size={19} color="var(--color-accent)" />
            <div>
              <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700, color: 'white' }}>
                {showPreview
                  ? 'Vista previa de factura simulada (A4)'
                  : 'Asistente de preparación de factura (Simulación)'}
              </h3>
              <div style={{ fontSize: '0.74rem', opacity: 0.88 }}>
                {accommodation.commercialName} · Ref. {initialDraft?.bookingReference || booking?.reference || 'DEMO'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            style={{
              background: 'rgba(255,255,255,0.16)',
              border: 'none',
              borderRadius: '50%',
              width: '32px',
              height: '32px',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Simulation Watermark Banner */}
        <div
          style={{
            backgroundColor: '#fef3c7',
            borderBottom: '1px solid #f59e0b',
            color: '#92400e',
            padding: '0.45rem 1.2rem',
            fontSize: '0.76rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0 }} />
          <span>BORRADOR DE SIMULACIÓN — SIN VALIDEZ FISCAL · No se asigna numeración definitiva ni se escribe en base de datos.</span>
        </div>

        {/* Body */}
        <div className="inv-modal-body" data-testid="invoice-modal-body">
          {(validationError || (!calc.valid && calc.error)) && (
            <div
              role="alert"
              data-testid="modal-validation-error"
              style={{
                backgroundColor: '#fef2f2',
                border: '1.5px solid #dc2626',
                color: '#991b1b',
                padding: '0.75rem 0.95rem',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.84rem',
                fontWeight: 600,
                marginBottom: '1rem',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.7rem'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1, minWidth: '200px' }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                <span>{validationError || calc.error}</span>
              </div>
              {showPreview && !readOnlyPreview && (
                <button
                  type="button"
                  onClick={() => setShowPreview(false)}
                  data-testid="back-to-form-error-btn"
                  style={{
                    padding: '0.42rem 0.8rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid #dc2626',
                    backgroundColor: 'white',
                    color: '#991b1b',
                    fontWeight: 700,
                    fontSize: '0.79rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <ArrowLeft size={14} /> Volver al formulario para completarlos
                </button>
              )}
            </div>
          )}

          {showPreview ? (
            <InvoiceA4Preview
              simRef={simRef}
              invoiceKind={invoiceKind}
              invoiceFormat={invoiceFormat}
              issueDate={issueDate}
              operationDate={operationDate}
              bookingReference={initialDraft?.bookingReference || booking?.reference || ''}
              checkIn={checkInVal}
              checkOut={checkOutVal}
              nights={nightsVal}
              concept={concept}
              exemptionReason={exemptionReason}
              issuer={issuer}
              customer={customer}
              accommodation={accommodation}
              calc={calc}
            />
          ) : (
            /* FORMULARIO DE PREPARACIÓN ASISTIDA */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
              {/* 1. Resumen informativo de la reserva */}
              {booking && (
                <div
                  style={{
                    backgroundColor: accommodation.softBg,
                    border: `1px solid ${headerBg}33`,
                    borderRadius: 'var(--radius-md)',
                    padding: '0.8rem 0.95rem'
                  }}
                >
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: headerBg, textTransform: 'uppercase', marginBottom: '0.45rem' }}>
                    Datos precargados de la reserva ({booking.reference})
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem', fontSize: '0.81rem' }}>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Estancia:</span>{' '}
                      <strong>{formatDateES(booking.checkIn)} a {formatDateES(booking.checkOut)}</strong> ({booking.nights} n.)
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Canal:</span> <strong>{channelObj.name}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Importe bruto:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(econSummary.grossAmount)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Anticipo cobrado:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(econSummary.deposit)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Anticipo facturado:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(invoicedAdvanceFromHistory)}</strong>
                    </div>
                    {econSummary.channelCommission > 0 && (
                      <div>
                        <span style={{ color: 'var(--color-text-muted)' }}>Comisión canal (interno):</span>{' '}
                        <strong className="inv-money">{formatCurrencyES(econSummary.channelCommission)}</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 2. Modalidad y Cálculo Económico */}
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: headerBg, marginBottom: '0.8rem' }}>
                  <Calculator size={16} /> Modalidad fiscal y cálculo económico
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                  <div>
                    <label style={labelStyle} htmlFor="inv-kind">Naturaleza de la factura</label>
                    <select
                      id="inv-kind"
                      value={invoiceKind}
                      onChange={(e) => {
                        const nextKind = e.target.value;
                        setInvoiceKind(nextKind);
                        if (nextKind === INVOICE_KINDS.ADVANCE && booking?.deposit > 0) {
                          setAmountInput(String(booking.deposit));
                        } else if (booking?.totalAmount !== undefined) {
                          setAmountInput(String(booking.totalAmount));
                        }
                        if (!conceptEdited) {
                          setConcept(
                            buildDefaultInvoiceConcept({
                              houseName: accommodation.commercialName,
                              checkIn: checkInVal,
                              checkOut: checkOutVal,
                              nights: nightsVal,
                              invoiceKind: nextKind
                            })
                          );
                        }
                      }}
                      style={inputStyle}
                    >
                      <option value={INVOICE_KINDS.FULL}>Íntegra</option>
                      <option value={INVOICE_KINDS.ADVANCE}>Anticipo</option>
                      <option value={INVOICE_KINDS.FINAL}>Final (descuenta anticipo)</option>
                      <option value={INVOICE_KINDS.RECTIFYING} disabled>Rectificativa (prevista en F4)</option>
                    </select>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-format">Formato de factura</label>
                    <select
                      id="inv-format"
                      value={invoiceFormat}
                      onChange={(e) => {
                        const nextFormat = e.target.value;
                        setInvoiceFormat(nextFormat);
                        if (nextFormat === INVOICE_FORMATS.SIMPLIFIED) {
                          clearFieldError('customerTaxId');
                          clearFieldError('customerAddress');
                        }
                      }}
                      style={inputStyle}
                    >
                      <option value={INVOICE_FORMATS.COMPLETE}>Completa</option>
                      <option value={INVOICE_FORMATS.SIMPLIFIED}>Simplificada</option>
                    </select>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-pricing-mode">Criterio de importe</label>
                    <select
                      id="inv-pricing-mode"
                      value={pricingMode}
                      onChange={(e) => setPricingMode(e.target.value)}
                      style={inputStyle}
                    >
                      <option value={PRICING_MODES.VAT_INCLUDED}>IVA incluido en el precio</option>
                      <option value={PRICING_MODES.VAT_EXCLUDED}>IVA añadido al precio (+ IVA)</option>
                    </select>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-tax-option">Tratamiento e IVA</label>
                    <select
                      id="inv-tax-option"
                      value={taxOption}
                      onChange={(e) => setTaxOption(e.target.value)}
                      style={inputStyle}
                    >
                      <option value="10">Gravada — IVA 10 %</option>
                      <option value="21">Gravada — IVA 21 %</option>
                      <option value="0">Gravada — Tipo 0 %</option>
                      <option value="exempt">Operación exenta de IVA</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.28rem' }}>
                      <label style={{ ...labelStyle, marginBottom: 0 }} htmlFor="inv-amount">
                        {pricingMode === PRICING_MODES.VAT_INCLUDED ? 'Importe total (€)' : 'Base imponible (€)'}
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsAmountLocked((v) => !v)}
                        data-testid="toggle-amount-lock-btn"
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          color: headerBg,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.2rem'
                        }}
                        title={isAmountLocked ? 'Desbloquear para editar importe' : 'Bloquear importe precargado'}
                      >
                        {isAmountLocked ? <Lock size={12} /> : <Unlock size={12} />}
                        {isAmountLocked ? 'Editar' : 'Bloquear'}
                      </button>
                    </div>
                    <input
                      id="inv-amount"
                      type="number"
                      step="0.01"
                      min="0"
                      readOnly={isAmountLocked}
                      value={amountInput}
                      onChange={(e) => {
                        setAmountInput(e.target.value);
                        clearFieldError('amount');
                      }}
                      style={getFieldStyle('amount', isAmountLocked)}
                    />
                    {fieldErrors.amount && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.25rem', fontWeight: 600 }}>
                        {fieldErrors.amount}
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-prev-adv">Anticipo ya facturado (€)</label>
                    <input
                      id="inv-prev-adv"
                      type="number"
                      step="0.01"
                      min="0"
                      value={previouslyInvoicedAdvance}
                      onChange={(e) => setPreviouslyInvoicedAdvance(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-issue-date">Fecha de emisión</label>
                    <input id="inv-issue-date" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} style={inputStyle} />
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-op-date">Fecha de operación</label>
                    <input id="inv-op-date" type="date" value={operationDate} onChange={(e) => setOperationDate(e.target.value)} style={inputStyle} />
                  </div>
                </div>

                {/* Concepto autogenerado y editable (F1-MEJ-002) */}
                <div style={{ marginBottom: '0.75rem' }}>
                  <label style={labelStyle} htmlFor="inv-concept">Concepto de la factura (autogenerado y editable)</label>
                  <textarea
                    id="inv-concept"
                    rows={2}
                    value={concept}
                    onChange={(e) => {
                      setConcept(e.target.value);
                      setConceptEdited(true);
                    }}
                    style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                  />
                </div>

                {taxOption === 'exempt' && (
                  <div style={{ marginBottom: '0.75rem' }}>
                    <label style={labelStyle} htmlFor="inv-exempt-reason">Motivo legal de exención</label>
                    <input
                      id="inv-exempt-reason"
                      type="text"
                      value={exemptionReason}
                      onChange={(e) => setExemptionReason(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                )}

                {/* Resumen numérico en vivo */}
                <div
                  data-testid="live-calc-box"
                  style={{
                    backgroundColor: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.75rem 0.9rem',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))',
                    gap: '0.65rem'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Base imponible</div>
                    <div className="inv-money" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--color-text)' }}>
                      {formatCurrencyES(calc.taxBase)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                      Cuota IVA ({calc.isExempt ? 'Exenta' : `${calc.vatRate} %`})
                    </div>
                    <div className="inv-money" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--color-secondary)' }}>
                      {calc.vatLabel}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Total factura</div>
                    <div className="inv-money" style={{ fontSize: '1.05rem', fontWeight: 800, color: headerBg }}>
                      {formatCurrencyES(calc.totalAmount)}
                    </div>
                  </div>
                  {calc.previouslyInvoicedAdvance > 0 && (
                    <div>
                      <div style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Anticipos previos</div>
                      <div className="inv-money" style={{ fontSize: '0.92rem', fontWeight: 700 }}>
                        {formatCurrencyES(calc.previouslyInvoicedAdvance)}
                      </div>
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Restante reserva</div>
                    <div className="inv-money" style={{ fontSize: '0.92rem', fontWeight: 700 }}>
                      {formatCurrencyES(calc.remainingAmount)}
                    </div>
                  </div>
                </div>
              </div>

              {/* 3. Datos fiscales del receptor */}
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: headerBg, marginBottom: '0.75rem' }}>
                  <User size={16} /> Datos fiscales del cliente (ficticios)
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '0.7rem' }}>
                  <div>
                    <label style={labelStyle} htmlFor="cust-name">Nombre / Razón social *</label>
                    <input
                      id="cust-name"
                      type="text"
                      value={customer.name}
                      onChange={(e) => {
                        setCustomer((p) => ({ ...p, name: e.target.value }));
                        clearFieldError('customerName');
                      }}
                      style={getFieldStyle('customerName')}
                    />
                    {fieldErrors.customerName && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.22rem', fontWeight: 600 }}>
                        {fieldErrors.customerName}
                      </div>
                    )}
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-taxid">
                      NIF / NIE / CIF {invoiceFormat === INVOICE_FORMATS.COMPLETE ? '*' : '(opcional en simplificada)'}
                    </label>
                    <input
                      id="cust-taxid"
                      type="text"
                      value={customer.taxId}
                      onChange={(e) => {
                        setCustomer((p) => ({ ...p, taxId: e.target.value }));
                        clearFieldError('customerTaxId');
                      }}
                      style={getFieldStyle('customerTaxId')}
                    />
                    {fieldErrors.customerTaxId && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.22rem', fontWeight: 600 }}>
                        {fieldErrors.customerTaxId}
                      </div>
                    )}
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-address">
                      Domicilio {invoiceFormat === INVOICE_FORMATS.COMPLETE ? '*' : '(opcional en simplificada)'}
                    </label>
                    <input
                      id="cust-address"
                      type="text"
                      value={customer.address}
                      onChange={(e) => {
                        setCustomer((p) => ({ ...p, address: e.target.value }));
                        clearFieldError('customerAddress');
                      }}
                      style={getFieldStyle('customerAddress')}
                    />
                    {fieldErrors.customerAddress && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.22rem', fontWeight: 600 }}>
                        {fieldErrors.customerAddress}
                      </div>
                    )}
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-cp">Código postal</label>
                    <input id="cust-cp" type="text" value={customer.postalCode} onChange={(e) => setCustomer((p) => ({ ...p, postalCode: e.target.value }))} style={inputStyle} />
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-city">Localidad</label>
                    <input id="cust-city" type="text" value={customer.city} onChange={(e) => setCustomer((p) => ({ ...p, city: e.target.value }))} style={inputStyle} />
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-prov">Provincia</label>
                    <input id="cust-prov" type="text" value={customer.province} onChange={(e) => setCustomer((p) => ({ ...p, province: e.target.value }))} style={inputStyle} />
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-country">País</label>
                    <input id="cust-country" type="text" value={customer.country} onChange={(e) => setCustomer((p) => ({ ...p, country: e.target.value }))} style={inputStyle} />
                  </div>
                  <div>
                    <label style={labelStyle} htmlFor="cust-email">Correo electrónico</label>
                    <input id="cust-email" type="email" value={customer.email} onChange={(e) => setCustomer((p) => ({ ...p, email: e.target.value }))} style={inputStyle} />
                  </div>
                </div>
              </div>

              {/* 4. Datos fiscales del emisor (plegable) */}
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.8rem 0.95rem' }}>
                <button
                  type="button"
                  onClick={() => setShowIssuerEdit((v) => !v)}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    color: headerBg,
                    fontWeight: 700,
                    fontSize: '0.86rem'
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Building2 size={16} /> Datos del emisor ({issuer.name})
                  </span>
                  <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                    {showIssuerEdit ? 'Ocultar' : 'Editar para esta factura'}
                  </span>
                </button>
                {showIssuerEdit && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '0.7rem', marginTop: '0.8rem' }}>
                    <div>
                      <label style={labelStyle}>Titular / Razón social</label>
                      <input type="text" value={issuer.name} onChange={(e) => setIssuer((p) => ({ ...p, name: e.target.value }))} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>NIF / CIF emisor</label>
                      <input type="text" value={issuer.taxId} onChange={(e) => setIssuer((p) => ({ ...p, taxId: e.target.value }))} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>Domicilio fiscal</label>
                      <input type="text" value={issuer.address} onChange={(e) => setIssuer((p) => ({ ...p, address: e.target.value }))} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>Fecha de cobro (anticipo/pago)</label>
                      <input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} style={inputStyle} />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div
          style={{
            padding: '0.85rem 1.2rem',
            borderTop: '1px solid var(--color-border)',
            backgroundColor: 'var(--color-background)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            gap: '0.55rem'
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '0.55rem 0.95rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--color-border)',
              backgroundColor: 'white',
              color: 'var(--color-text)',
              fontWeight: 600,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            {readOnlyPreview ? 'Cerrar' : 'Cancelar'}
          </button>

          {!readOnlyPreview && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
              {showPreview ? (
                <button
                  type="button"
                  onClick={() => setShowPreview(false)}
                  style={{
                    padding: '0.55rem 0.95rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-border)',
                    backgroundColor: 'white',
                    color: headerBg,
                    fontWeight: 600,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <ArrowLeft size={15} /> Volver a editar
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleSaveDraftClick}
                    data-testid="save-draft-btn"
                    style={{
                      padding: '0.55rem 0.95rem',
                      borderRadius: 'var(--radius-sm)',
                      border: `1px solid ${headerBg}`,
                      backgroundColor: 'white',
                      color: headerBg,
                      fontWeight: 600,
                      fontSize: '0.84rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Save size={15} /> Guardar borrador
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (validateBeforeAction(false)) setShowPreview(true);
                    }}
                    data-testid="preview-sim-btn"
                    style={{
                      padding: '0.55rem 0.95rem',
                      borderRadius: 'var(--radius-sm)',
                      border: 'none',
                      backgroundColor: 'var(--color-secondary)',
                      color: 'white',
                      fontWeight: 600,
                      fontSize: '0.84rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Eye size={15} /> Vista previa simulada
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={handleConfirmSimClick}
                disabled={isConfirming}
                data-testid="confirm-sim-btn"
                style={{
                  padding: '0.55rem 1.05rem',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  backgroundColor: headerBg,
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.84rem',
                  cursor: isConfirming ? 'not-allowed' : 'pointer',
                  opacity: isConfirming ? 0.65 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem'
                }}
              >
                <CheckCircle2 size={15} /> {isConfirming ? 'Confirmando...' : 'Confirmar simulación'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default InvoicePrepModal;
