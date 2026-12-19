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
  RECTIFICATION_MODES,
  RECTIFICATION_TYPES,
  DEFAULT_SIMPLIFIED_LIMIT_EUR,
  TRANSITIONAL_VAT_START_DATE,
  calculateInvoiceAmounts,
  calculateMixedInvoiceLines,
  calculateRectificationAmounts,
  determineAutomaticTaxTreatment,
  resolveDefaultInvoiceFormat,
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
  rectifyingInvoice = null,
  rectifiableSummary = null,
  readOnlyPreview = false,
  invoicedAdvanceFromHistory = 0,
  fiscalConfig = MOCK_FISCAL_CONFIG_DEFAULT,
  runtime = null,
  onClose,
  onSaveCustomer,
  onSaveDraft,
  onConfirmSimulation
}) => {
  const isProd = Boolean(runtime?.isProductionFiscal);
  const emissionEnabled = Boolean(runtime?.fiscalEmissionEnabled);
  const isRectifying = Boolean(
    rectifyingInvoice || initialDraft?.invoiceKind === INVOICE_KINDS.RECTIFYING
  );
  const origDoc = rectifyingInvoice || null;
  const effBase = rectifiableSummary?.base ?? origDoc?.taxBase ?? 0;
  const effVat = rectifiableSummary?.vat ?? origDoc?.vatAmount ?? 0;
  const effTotal = rectifiableSummary?.total ?? origDoc?.totalAmount ?? 0;
  const rectCount = rectifiableSummary?.count ?? 0;

  const todayISO = new Date().toISOString().split('T')[0];
  const houseId = initialDraft?.houseId || origDoc?.houseId || booking?.houseId || 'gredos';
  const houseObj = HOUSES.find((h) => h.id === houseId) || HOUSES[0];
  const accommodation =
    fiscalConfig?.accommodations?.[houseId] ||
    MOCK_FISCAL_CONFIG_DEFAULT.accommodations[houseId] ||
    MOCK_FISCAL_CONFIG_DEFAULT.accommodations.gredos;
  const channelId = initialDraft?.channelId || origDoc?.channelId || booking?.channelId || 'direct';
  const channelObj = CHANNELS.find((c) => c.id === channelId) || { name: channelId };

  // Fuente única de verdad: anticipos efectivamente facturados (nunca borradores ni cobros sin facturar)
  const authoritativeAdvanceInvoiced = isRectifying
    ? 0
    : readOnlyPreview && initialDraft?.previouslyInvoicedAdvance !== undefined
      ? Number(initialDraft.previouslyInvoicedAdvance || 0)
      : Number(invoicedAdvanceFromHistory || 0);

  const hasConfirmedAdvances = !isRectifying && authoritativeAdvanceInvoiced > 0;

  const defaultKind = isRectifying
    ? INVOICE_KINDS.RECTIFYING
    : initialDraft?.invoiceKind &&
        !(hasConfirmedAdvances && initialDraft.invoiceKind === INVOICE_KINDS.FULL)
      ? initialDraft.invoiceKind
      : hasConfirmedAdvances
        ? INVOICE_KINDS.FINAL
        : INVOICE_KINDS.FULL;

  const [showPreview, setShowPreview] = useState(Boolean(readOnlyPreview));
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);

  const checkInVal = initialDraft?.checkIn || origDoc?.checkIn || booking?.checkIn || '';
  const checkOutVal = initialDraft?.checkOut || origDoc?.checkOut || booking?.checkOut || '';
  const nightsVal = initialDraft?.nights || origDoc?.nights || booking?.nights || 1;
  const billingStartDate = fiscalConfig?.defaults?.billingStartDate || TRANSITIONAL_VAT_START_DATE;

  const simplifiedLimitEur =
    Number(fiscalConfig?.defaults?.simplifiedLimitEur) === 400
      ? 400
      : DEFAULT_SIMPLIFIED_LIMIT_EUR;

  const initialGrossAmount =
    initialDraft?.amountInput !== undefined
      ? Number(initialDraft.amountInput)
      : initialDraft?.totalAmount !== undefined
        ? Number(initialDraft.totalAmount)
        : Number(booking?.totalAmount || 0);

  const [invoiceKind, setInvoiceKind] = useState(defaultKind);
  const [rectificationMode, setRectificationMode] = useState(
    initialDraft?.rectificationMode || RECTIFICATION_MODES.DIFFERENCES
  );
  const [rectificationType, setRectificationType] = useState(
    initialDraft?.rectificationType || RECTIFICATION_TYPES.PARTIAL_REDUCTION
  );
  const [rectificationReason, setRectificationReason] = useState(
    initialDraft?.rectificationReason || ''
  );
  const [invoiceFormat, setInvoiceFormat] = useState(
    () =>
      initialDraft?.invoiceFormat ||
      resolveDefaultInvoiceFormat({
        totalAmount: initialGrossAmount,
        simplifiedLimitEur,
        configuredDefault: fiscalConfig?.defaults?.invoiceFormat || INVOICE_FORMATS.SIMPLIFIED,
        isRectifying,
        origFormat: origDoc?.invoiceFormat || null
      })
  );
  const [pricingMode, setPricingMode] = useState(
    initialDraft?.pricingMode ||
      origDoc?.pricingMode ||
      fiscalConfig?.defaults?.pricingMode ||
      PRICING_MODES.VAT_INCLUDED
  );

  const autoTaxRuleInitial = determineAutomaticTaxTreatment({
    nights: nightsVal,
    accrualDate: initialDraft?.accrualDate || initialDraft?.operationDate || checkInVal || todayISO,
    billingStartDate,
    isAdvance: defaultKind === INVOICE_KINDS.ADVANCE
  });

  const [taxOption, setTaxOption] = useState(() => {
    const src = initialDraft || origDoc;
    if (src?.taxTreatment === TAX_TREATMENTS.EXEMPT) return 'exempt';
    if (src?.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT) return 'not_subject';
    if (src?.taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO) return '0';
    if (src?.vatRate === 21) return '21';
    if (src?.vatRate === 10) return '10';
    return autoTaxRuleInitial.taxOption;
  });
  const [taxManuallyOverridden, setTaxManuallyOverridden] = useState(Boolean(initialDraft?.taxOverrideReason));
  const [taxOverrideReason, setTaxOverrideReason] = useState(initialDraft?.taxOverrideReason || '');
  const [exemptionReason, setExemptionReason] = useState(() => {
    if (initialDraft?.exemptionReason) return initialDraft.exemptionReason;
    if (origDoc?.exemptionReason) return origDoc.exemptionReason;
    return autoTaxRuleInitial.exemptionReason || '';
  });

  const [mixedLines, setMixedLines] = useState(() =>
    Array.isArray(initialDraft?.mixedLines) && initialDraft.mixedLines.length > 1
      ? initialDraft.mixedLines.map((l) => ({
          concept: l.concept || '',
          amount: String(l.totalAmount ?? l.taxBase ?? ''),
          taxTreatment: l.taxTreatment || TAX_TREATMENTS.TAXABLE,
          vatRate: Number(l.vatRate ?? 10),
          exemptionReason: l.exemptionReason || '',
          accrualDate: l.accrualDate || ''
        }))
      : null
  );

  const [amountInput, setAmountInput] = useState(() => {
    if (initialDraft?.amountInput !== undefined) return String(initialDraft.amountInput);
    if (isRectifying) return '';
    if (initialDraft?.totalAmount !== undefined) return String(initialDraft.totalAmount);
    if (booking?.totalAmount !== undefined) return String(booking.totalAmount);
    return '0';
  });
  const [isAmountLocked, setIsAmountLocked] = useState(() => {
    if (isRectifying) return false;
    const initialVal =
      initialDraft?.amountInput !== undefined
        ? Number(initialDraft.amountInput)
        : initialDraft?.totalAmount !== undefined
          ? Number(initialDraft.totalAmount)
          : Number(booking?.totalAmount || 0);
    return initialVal > 0;
  });

  const [previouslyInvoicedAdvance] = useState(String(authoritativeAdvanceInvoiced));
  const eligibleAdvancePayments = useMemo(
    () =>
      (booking?.payments || []).filter(
        (p) =>
          p.movementType === 'payment' &&
          p.paymentScope === 'gross_customer' &&
          !p.isReversed &&
          !p.invoicedDocumentId
      ),
    [booking]
  );
  const [sourcePaymentId, setSourcePaymentId] = useState(initialDraft?.sourcePaymentId || '');
  const priorAdvancesList = useMemo(
    () =>
      Array.isArray(initialDraft?.priorAdvances) && initialDraft.priorAdvances.length > 0
        ? initialDraft.priorAdvances
        : Array.isArray(booking?.advanceInvoices)
          ? booking.advanceInvoices
          : [],
    [initialDraft, booking]
  );

  // Fechas diferenciadas (expedición real, operación, devengo, cobro cliente sin inventar, liquidación plataforma)
  const [issueDate, setIssueDate] = useState(initialDraft?.issueDate || todayISO);
  const [operationDate, setOperationDate] = useState(
    initialDraft?.operationDate || origDoc?.operationDate || checkInVal || todayISO
  );
  const [accrualDate, setAccrualDate] = useState(
    initialDraft?.accrualDate || initialDraft?.operationDate || origDoc?.accrualDate || checkInVal || todayISO
  );
  const [customerPaymentDate, setCustomerPaymentDate] = useState(
    initialDraft?.customerPaymentDate ||
      initialDraft?.paymentDate ||
      booking?.customerPaymentDate ||
      ''
  );
  const [platformPayoutDate, setPlatformPayoutDate] = useState(
    initialDraft?.platformPayoutDate || booking?.platformPayoutDate || ''
  );

  const [conceptEdited, setConceptEdited] = useState(Boolean(initialDraft?.concept));
  const [concept, setConcept] = useState(() => {
    if (initialDraft?.concept) return initialDraft.concept;
    if (isRectifying && origDoc?.simNumber) {
      return `Rectificación de factura ${origDoc.simNumber} (${accommodation.commercialName}).`;
    }
    return buildDefaultInvoiceConcept({
      houseName: accommodation.commercialName,
      checkIn: checkInVal,
      checkOut: checkOutVal,
      nights: nightsVal,
      invoiceKind: defaultKind
    });
  });

  const [issuer, setIssuer] = useState(() => ({
    ...MOCK_FISCAL_CONFIG_DEFAULT.issuer,
    ...(fiscalConfig?.issuer || {}),
    ...(origDoc?.issuer || {}),
    ...(initialDraft?.issuer || {})
  }));

  const [customer, setCustomer] = useState(() => ({
    name:
      initialDraft?.customer?.name ??
      origDoc?.customer?.name ??
      booking?.customerDefaults?.name ??
      booking?.guestName ??
      '',
    taxId:
      initialDraft?.customer?.taxId ??
      origDoc?.customer?.taxId ??
      booking?.customerDefaults?.taxId ??
      '',
    address:
      initialDraft?.customer?.address ??
      origDoc?.customer?.address ??
      booking?.customerDefaults?.address ??
      '',
    postalCode:
      initialDraft?.customer?.postalCode ??
      origDoc?.customer?.postalCode ??
      booking?.customerDefaults?.postalCode ??
      '',
    city:
      initialDraft?.customer?.city ??
      origDoc?.customer?.city ??
      booking?.customerDefaults?.city ??
      '',
    province:
      initialDraft?.customer?.province ??
      origDoc?.customer?.province ??
      booking?.customerDefaults?.province ??
      '',
    country:
      initialDraft?.customer?.country ??
      origDoc?.customer?.country ??
      booking?.customerDefaults?.country ??
      'España',
    email:
      initialDraft?.customer?.email ??
      origDoc?.customer?.email ??
      booking?.customerDefaults?.email ??
      ''
  }));

  const [validationError, setValidationError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [isConfirming, setIsConfirming] = useState(false);
  const [showIssueConfirm, setShowIssueConfirm] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);
  const [customerSavedMsg, setCustomerSavedMsg] = useState('');
  const confirmLockRef = useRef(false);
  const saveLockRef = useRef(false);
  const savedCustomerSnapshotRef = useRef(JSON.stringify(customer));
  const idempotencyRef = useRef({ draft: { fp: '', key: '' }, issue: { fp: '', key: '' } });

  const resolvedBookingId = initialDraft?.bookingId || booking?.id || null;
  const resolvedAccommodationAddress =
    initialDraft?.accommodationAddress ||
    accommodation?.accommodationAddress ||
    '';
  const hasUnsavedCustomerChanges =
    !readOnlyPreview && JSON.stringify(customer) !== savedCustomerSnapshotRef.current;

  const handleSafeClose = () => {
    if (
      hasUnsavedCustomerChanges &&
      typeof window !== 'undefined' &&
      !window.confirm('Tienes cambios sin guardar en los datos fiscales del cliente. ¿Seguro que quieres cerrar sin guardar?')
    ) {
      return;
    }
    onClose?.();
  };

  const handleSaveCustomerClick = async () => {
    if (!resolvedBookingId || isSavingCustomer || isSavingDraft || isConfirming) return;
    setIsSavingCustomer(true);
    setValidationError('');
    setCustomerSavedMsg('');
    try {
      await onSaveCustomer?.({
        bookingId: resolvedBookingId,
        customer: { ...customer }
      });
      savedCustomerSnapshotRef.current = JSON.stringify(customer);
      setCustomerSavedMsg('Datos fiscales del cliente guardados correctamente.');
    } catch (err) {
      setValidationError(err?.message || 'No se pudieron guardar los datos fiscales del cliente.');
    } finally {
      setIsSavingCustomer(false);
    }
  };

  const resolveIdempotencyKey = (op, payload) => {
    const { createdAt: _c, updatedAt: _u, idempotencyKey: _k, ...stable } = payload;
    const fp = JSON.stringify(stable);
    const slot = idempotencyRef.current[op];
    if (slot.fp === fp && slot.key) {
      return slot.key;
    }
    const rnd =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const nextKey = `${op}-${rnd}`;
    idempotencyRef.current[op] = { fp, key: nextKey };
    return nextKey;
  };

  const econSummary = useMemo(
    () => getBookingEconomicSummary(booking || initialDraft || {}),
    [booking, initialDraft]
  );

  const taxTreatment =
    taxOption === 'exempt'
      ? TAX_TREATMENTS.EXEMPT
      : taxOption === 'not_subject'
        ? TAX_TREATMENTS.NOT_SUBJECT
        : taxOption === '0'
          ? TAX_TREATMENTS.TAXABLE_ZERO
          : TAX_TREATMENTS.TAXABLE;
  const vatRate = taxOption === '21' ? 21 : taxOption === '10' ? 10 : 0;

  const currentAutoTaxRule = useMemo(
    () =>
      determineAutomaticTaxTreatment({
        nights: nightsVal,
        accrualDate: accrualDate || operationDate || checkInVal || todayISO,
        billingStartDate,
        isAdvance: invoiceKind === INVOICE_KINDS.ADVANCE
      }),
    [nightsVal, accrualDate, operationDate, checkInVal, todayISO, billingStartDate, invoiceKind]
  );

  const preStartUninvoicedPayments = useMemo(
    () =>
      (booking?.payments || []).filter(
        (p) =>
          p.movementType === 'payment' &&
          p.paymentScope === 'gross_customer' &&
          !p.isReversed &&
          !p.invoicedDocumentId &&
          p.paymentDate &&
          p.paymentDate < billingStartDate
      ),
    [booking, billingStartDate]
  );

  const preStartUninvoicedTotal = useMemo(
    () =>
      Number(
        preStartUninvoicedPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0).toFixed(2)
      ),
    [preStartUninvoicedPayments]
  );

  const hasTransitionalPreDecPayment = useMemo(() => {
    if (!checkInVal || checkInVal < billingStartDate) return false;
    if (invoiceKind === INVOICE_KINDS.ADVANCE && customerPaymentDate && customerPaymentDate < billingStartDate) {
      return true;
    }
    return (booking?.payments || []).some(
      (p) =>
        p.movementType === 'payment' &&
        !p.isReversed &&
        p.paymentDate &&
        p.paymentDate < billingStartDate
    );
  }, [booking, checkInVal, invoiceKind, customerPaymentDate, billingStartDate]);

  const useMixedLines = !isRectifying && Array.isArray(mixedLines) && mixedLines.length > 1;

  const activateMixedPreStartSplit = () => {
    const grossTotal = Number(String(amountInput).replace(',', '.')) || Number(booking?.totalAmount || 0);
    const exemptPart = Math.min(grossTotal, preStartUninvoicedTotal > 0 ? preStartUninvoicedTotal : 0);
    const taxablePart = Math.max(0, Number((grossTotal - exemptPart).toFixed(2)));
    const firstPreDate = preStartUninvoicedPayments[0]?.paymentDate || '';
    const linesToSet = [];
    if (exemptPart > 0) {
      linesToSet.push({
        concept: `Parte de estancia correspondiente a anticipo cobrado el ${formatDateES(firstPreDate)} (anterior al ${formatDateES(billingStartDate)})`,
        amount: String(exemptPart),
        taxTreatment: TAX_TREATMENTS.EXEMPT,
        vatRate: 0,
        exemptionReason: `Anticipo efectivamente cobrado antes del ${formatDateES(billingStartDate)} en operación anteriormente exenta (art. 75.Dos y art. 20.Uno.23.º LIVA).`,
        accrualDate: firstPreDate
      });
    }
    if (taxablePart > 0) {
      linesToSet.push({
        concept: `Resto de estancia en ${accommodation.commercialName} del ${formatDateES(checkInVal)} al ${formatDateES(checkOutVal)} (${nightsVal} ${Number(nightsVal) === 1 ? 'noche' : 'noches'})`,
        amount: String(taxablePart),
        taxTreatment: TAX_TREATMENTS.TAXABLE,
        vatRate: 10,
        exemptionReason: '',
        accrualDate: checkInVal || operationDate
      });
    }
    if (linesToSet.length >= 2) {
      setMixedLines(linesToSet);
    }
  };

  const calc = useMemo(() => {
    if (isRectifying) {
      if (readOnlyPreview && initialDraft) {
        return {
          valid: true,
          error: null,
          taxBase: Number(initialDraft.taxBase || 0),
          vatRate: Number(initialDraft.vatRate || 0),
          vatAmount: Number(initialDraft.vatAmount || 0),
          totalAmount: Number(initialDraft.totalAmount || 0),
          previouslyInvoicedAdvance: 0,
          remainingAmount: Number(initialDraft.remainingAmount || 0),
          isExempt: initialDraft.taxTreatment === TAX_TREATMENTS.EXEMPT,
          vatLabel:
            initialDraft.taxTreatment === TAX_TREATMENTS.EXEMPT
              ? 'Exento'
              : formatCurrencyES(initialDraft.vatAmount || 0)
        };
      }
      return calculateRectificationAmounts({
        rectificationType,
        rectificationMode,
        amount: amountInput,
        pricingMode,
        taxTreatment,
        vatRate,
        currentEffectiveBase: effBase,
        currentEffectiveVat: effVat,
        currentEffectiveTotal: effTotal
      });
    }
    if (useMixedLines) {
      return calculateMixedInvoiceLines(mixedLines, {
        pricingMode,
        bookingGrossTotal: booking?.totalAmount ?? initialDraft?.totalAmount ?? null,
        previouslyInvoicedAdvance
      });
    }
    return calculateInvoiceAmounts({
      amount: amountInput,
      pricingMode,
      taxTreatment,
      vatRate,
      invoiceKind,
      previouslyInvoicedAdvance,
      previouslyInvoicedAdvanceBase:
        invoiceKind === INVOICE_KINDS.FINAL
          ? booking?.invoicingState?.advanceInvoicedBase ??
            booking?.previouslyInvoicedAdvanceBase ??
            null
          : null,
      previouslyInvoicedAdvanceVat:
        invoiceKind === INVOICE_KINDS.FINAL
          ? booking?.invoicingState?.advanceInvoicedVat ??
            booking?.previouslyInvoicedAdvanceVat ??
            null
          : null,
      bookingGrossTotal: booking?.totalAmount ?? initialDraft?.totalAmount ?? null
    });
  }, [
    isRectifying,
    readOnlyPreview,
    rectificationType,
    rectificationMode,
    useMixedLines,
    mixedLines,
    amountInput,
    pricingMode,
    taxTreatment,
    vatRate,
    effBase,
    effVat,
    effTotal,
    invoiceKind,
    previouslyInvoicedAdvance,
    booking,
    initialDraft
  ]);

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
    if (strictForSim && issueDate && issueDate > todayISO) {
      errors.issueDate = 'No se permiten fechas de expedición futuras.';
      missingLabels.push('Fecha de emisión no futura');
    }
    if (
      !isRectifying &&
      invoiceFormat === INVOICE_FORMATS.SIMPLIFIED &&
      strictForSim &&
      calc.totalAmount > simplifiedLimitEur + 0.001
    ) {
      errors.invoiceFormat = `El importe (${formatCurrencyES(calc.totalAmount)}) supera el límite de factura simplificada (${formatCurrencyES(simplifiedLimitEur)}). Cambia a Factura completa.`;
      missingLabels.push('Factura completa obligatoria');
    }
    if (
      (taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT) &&
      strictForSim &&
      (!exemptionReason.trim() || exemptionReason.trim().length < 8)
    ) {
      errors.exemptionReason =
        taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
          ? 'Indica la referencia normativa que justifica la no sujeción al IVA.'
          : 'Indica la referencia normativa que justifica la exención de IVA.';
      missingLabels.push('Referencia normativa obligatoria');
    }
    if (!isRectifying && invoiceKind === INVOICE_KINDS.ADVANCE && strictForSim && !sourcePaymentId && eligibleAdvancePayments.length > 0) {
      errors.sourcePayment = 'Selecciona el cobro recibido que corresponde a este anticipo.';
      missingLabels.push('Cobro de anticipo');
    }
    if (!isRectifying && invoiceKind === INVOICE_KINDS.ADVANCE && strictForSim && eligibleAdvancePayments.length === 0 && !initialDraft?.sourcePaymentId) {
      errors.sourcePayment = 'Registra primero el cobro recibido antes de confirmar la factura de anticipo.';
      missingLabels.push('Cobro recibido registrado');
    }
    if (!isRectifying && invoiceKind === INVOICE_KINDS.ADVANCE && booking) {
      const bkTotal = Number(booking.totalAmount || 0);
      const maxRemaining = Math.max(0, Number((bkTotal - authoritativeAdvanceInvoiced).toFixed(2)));
      if (bkTotal <= 0) {
        errors.amount =
          'Esta reserva no tiene importe total válido (0,00 €). No procede confirmar una factura de anticipo sin importe total de reserva.';
        missingLabels.push('Importe total de reserva válido');
      } else if (calc.totalAmount > maxRemaining + 0.009) {
        errors.amount = `El importe del anticipo (${formatCurrencyES(calc.totalAmount)}) supera el importe pendiente de facturar de la reserva (${formatCurrencyES(maxRemaining)}).`;
        missingLabels.push('Anticipo <= importe pendiente');
      }
    }
    if (!isRectifying && invoiceKind === INVOICE_KINDS.FULL && hasConfirmedAdvances) {
      errors.amount =
        'Ya existen anticipos facturados para esta reserva. Emite una Factura final para descontarlos sin duplicar IVA.';
      missingLabels.push('Usar Factura final');
    }
    if (!isRectifying && invoiceKind === INVOICE_KINDS.FINAL && strictForSim && calc.totalAmount <= 0) {
      errors.amount = 'La reserva ya está totalmente facturada mediante anticipos. No se emite otra factura económica.';
      missingLabels.push('Importe restante > 0');
    }
    if (isRectifying && (!rectificationReason.trim() || rectificationReason.trim().length < 5)) {
      errors.rectificationReason = 'Indica el motivo de rectificación (mínimo 5 caracteres).';
      missingLabels.push('Motivo de rectificación');
    }
    if (invoiceFormat !== INVOICE_FORMATS.SIMPLIFIED && !customer.name.trim()) {
      errors.customerName = 'Indica el nombre y apellidos o razón social del receptor.';
      missingLabels.push('Nombre / Razón social');
    }
    if (strictForSim && invoiceFormat === INVOICE_FORMATS.COMPLETE) {
      if (!customer.taxId.trim()) {
        errors.customerTaxId = isProd
          ? 'Obligatorio en factura completa.'
          : 'Obligatorio en factura completa (usa un NIF/NIE/CIF ficticio).';
        missingLabels.push('NIF / NIE / CIF');
      }
      if (!customer.address.trim()) {
        errors.customerAddress = isProd
          ? 'Obligatorio en factura completa.'
          : 'Obligatorio en factura completa (usa un domicilio ficticio).';
        missingLabels.push('Domicilio');
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setValidationError(
        strictForSim
          ? isProd
            ? `No se puede confirmar la factura. Faltan datos obligatorios: ${missingLabels.join(', ')}.`
            : `No se puede confirmar la simulación. Faltan datos obligatorios: ${missingLabels.join(', ')}.`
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
      version: initialDraft?.version ?? null,
      bookingId: initialDraft?.bookingId || origDoc?.bookingId || booking?.id || null,
      sourcePaymentId:
        invoiceKind === INVOICE_KINDS.ADVANCE ? sourcePaymentId || null : null,
      previouslyInvoicedAdvanceBase:
        invoiceKind === INVOICE_KINDS.FINAL
          ? booking?.invoicingState?.advanceInvoicedBase ??
            booking?.previouslyInvoicedAdvanceBase ??
            null
          : null,
      previouslyInvoicedAdvanceVat:
        invoiceKind === INVOICE_KINDS.FINAL
          ? booking?.invoicingState?.advanceInvoicedVat ??
            booking?.previouslyInvoicedAdvanceVat ??
            null
          : null,
      bookingReference:
        initialDraft?.bookingReference || origDoc?.bookingReference || booking?.reference || 'SIN-REF',
      houseId,
      accommodationAddress: resolvedAccommodationAddress,
      channelId,
      checkIn: checkInVal,
      checkOut: checkOutVal,
      nights: nightsVal,
      invoiceKind,
      ...(isRectifying
        ? {
            rectifiedDocumentId: initialDraft?.rectifiedDocumentId || origDoc?.id || null,
            rectifiedDocumentNumber:
              initialDraft?.rectifiedDocumentNumber || origDoc?.simNumber || '',
            rectifiedDocumentDate:
              initialDraft?.rectifiedDocumentDate || origDoc?.issueDate || '',
            rectificationMode,
            rectificationType,
            rectificationReason: rectificationReason.trim(),
            substitutionTarget:
              rectificationMode === RECTIFICATION_MODES.SUBSTITUTION
                ? {
                    taxBase: calc.replacementBase,
                    vatAmount: calc.replacementVat,
                    totalAmount: calc.replacementTotal
                  }
                : null
          }
        : {}),
      invoiceFormat,
      pricingMode,
      taxTreatment,
      vatRate: calc.vatRate,
      exemptionReason:
        taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
          ? exemptionReason.trim()
          : '',
      concept:
        concept.trim() ||
        buildDefaultInvoiceConcept({
          houseName: accommodation.commercialName,
          checkIn: checkInVal,
          checkOut: checkOutVal,
          nights: nightsVal,
          invoiceKind
        }),
      amountInput: useMixedLines ? calc.totalAmount : Number(String(amountInput).replace(',', '.')) || 0,
      previouslyInvoicedAdvance: calc.previouslyInvoicedAdvance,
      taxBase: calc.taxBase,
      vatAmount: calc.vatAmount,
      totalAmount: calc.totalAmount,
      remainingAmount: calc.remainingAmount,
      issueDate,
      operationDate,
      accrualDate,
      paymentDate: customerPaymentDate || null,
      customerPaymentDate: customerPaymentDate || null,
      platformPayoutDate: platformPayoutDate || null,
      taxOverrideReason: taxManuallyOverridden ? taxOverrideReason.trim() : '',
      ...(useMixedLines ? { mixedLines: calc.lines, taxBreakdown: calc.taxBreakdown } : {}),
      createdAt: initialDraft?.createdAt || nowISO,
      updatedAt: nowISO,
      customer: { ...customer },
      issuer: { ...issuer }
    };
  };

  const handleSaveDraftClick = async () => {
    if (saveLockRef.current || isSavingDraft) return;
    if (!validateBeforeAction(false)) return;
    saveLockRef.current = true;
    setIsSavingDraft(true);
    setValidationError('');
    try {
      const payload = buildPayload();
      payload.idempotencyKey = resolveIdempotencyKey('draft', payload);
      await onSaveDraft?.(payload);
      savedCustomerSnapshotRef.current = JSON.stringify(customer);
    } catch (err) {
      setValidationError(err?.message || (isProd ? 'No se pudo guardar el borrador.' : 'No se pudo guardar el borrador en STAGING.'));
    } finally {
      setIsSavingDraft(false);
      saveLockRef.current = false;
    }
  };

  const handleRequestConfirmIssue = () => {
    if (confirmLockRef.current || isConfirming || isSavingDraft) return;
    if (!validateBeforeAction(true)) return;
    setValidationError('');
    setShowIssueConfirm(true);
  };

  const handleConfirmSimClick = async () => {
    if (confirmLockRef.current || isConfirming) return;
    if (!validateBeforeAction(true)) {
      setShowIssueConfirm(false);
      return;
    }
    confirmLockRef.current = true;
    setIsConfirming(true);
    setValidationError('');
    try {
      const payload = buildPayload();
      payload.idempotencyKey = resolveIdempotencyKey('issue', payload);
      await onConfirmSimulation?.(payload);
    } catch (err) {
      setValidationError(err?.message || (isProd ? 'No se pudo confirmar la factura.' : 'No se pudo confirmar la factura de prueba en STAGING.'));
      setShowIssueConfirm(false);
    } finally {
      setIsConfirming(false);
      confirmLockRef.current = false;
    }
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
      onClick={handleSafeClose}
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
                  ? isProd
                    ? 'Vista previa de factura (A4)'
                    : 'Vista previa de factura simulada (A4)'
                  : isProd
                    ? 'Asistente de preparación de factura'
                    : 'Asistente de preparación de factura (Simulación)'}
              </h3>
              <div style={{ fontSize: '0.74rem', opacity: 0.88 }}>
                {accommodation.commercialName} · Ref. {initialDraft?.bookingReference || booking?.reference || 'DEMO'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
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

        {/* Environment Watermark Banner */}
        {(!isProd || !emissionEnabled) && (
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
            <span>
              {isProd
                ? 'Emisión fiscal temporalmente desactivada. Puedes preparar y guardar borradores'
                : 'ENTORNO DE PRUEBAS (STAGING) — Borradores persistentes y facturas de prueba sin validez fiscal.'}
            </span>
          </div>
        )}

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

          {customerSavedMsg && (
            <div
              role="status"
              data-testid="customer-saved-banner"
              style={{
                backgroundColor: '#f0fdf4',
                border: '1.5px solid #22c55e',
                color: '#166534',
                padding: '0.6rem 0.9rem',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
            >
              <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
              <span>{customerSavedMsg}</span>
            </div>
          )}

          {showPreview ? (
            <InvoiceA4Preview
              simRef={simRef}
              invoiceKind={invoiceKind}
              invoiceFormat={invoiceFormat}
              issueDate={issueDate}
              operationDate={operationDate}
              accrualDate={accrualDate}
              checkIn={checkInVal}
              checkOut={checkOutVal}
              nights={nightsVal}
              concept={concept}
              exemptionReason={exemptionReason}
              issuer={issuer}
              customer={customer}
              accommodation={accommodation}
              accommodationAddress={resolvedAccommodationAddress}
              calc={calc}
              isIssued={Boolean(
                readOnlyPreview &&
                  (initialDraft?.status === 'issued' || initialDraft?.status === 'simulated_issued')
              )}
              isFiscalReal={isProd}
              rectifiedDocumentNumber={
                initialDraft?.rectifiedDocumentNumber || origDoc?.simNumber || ''
              }
              rectifiedDocumentDate={
                initialDraft?.rectifiedDocumentDate || origDoc?.issueDate || ''
              }
              rectificationMode={rectificationMode}
              rectificationReason={rectificationReason}
              substitutionTarget={
                initialDraft?.substitutionTarget ||
                (isRectifying && rectificationMode === RECTIFICATION_MODES.SUBSTITUTION
                  ? {
                      taxBase: calc.replacementBase,
                      vatAmount: calc.replacementVat,
                      totalAmount: calc.replacementTotal
                    }
                  : null)
              }
              fullStayTotal={
                initialDraft?.fullStayTotal ??
                (invoiceKind === INVOICE_KINDS.FINAL
                  ? Number(String(amountInput).replace(',', '.')) || booking?.totalAmount || null
                  : null)
              }
              priorAdvances={priorAdvancesList}
            />
          ) : (
            /* FORMULARIO DE PREPARACIÓN ASISTIDA */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
              {/* 1. Resumen informativo de la factura original (si es rectificativa) o de la reserva */}
              {isRectifying && (origDoc || initialDraft?.rectifiedDocumentNumber) && (
                <div
                  data-testid="rectifying-original-summary"
                  style={{
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fca5a5',
                    borderRadius: 'var(--radius-md)',
                    padding: '0.85rem 0.95rem'
                  }}
                >
                  <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#991b1b', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
                    Factura rectificativa de {origDoc?.simNumber || initialDraft?.rectifiedDocumentNumber}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem', fontSize: '0.81rem' }}>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Fecha original:</span>{' '}
                      <strong>{formatDateES(origDoc?.issueDate || initialDraft?.rectifiedDocumentDate)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Importe original:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(origDoc?.totalAmount ?? effTotal)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Rectificaciones previas:</span>{' '}
                      <strong>{rectCount}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Saldo rectificable actual:</span>{' '}
                      <strong className="inv-money" style={{ color: '#991b1b' }}>{formatCurrencyES(effTotal)}</strong>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#7f1d1d', marginTop: '0.45rem' }}>
                    La factura original permanece inmutable. Emitir una rectificativa corrige el documento fiscal, pero no registra una devolución bancaria ni reabre la reserva.
                  </div>
                </div>
              )}

              {!isRectifying && booking && (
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
                      <span style={{ color: 'var(--color-text-muted)' }}>Anticipo solicitado:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(econSummary.deposit)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Anticipo facturado:</span>{' '}
                      <strong className="inv-money">{formatCurrencyES(authoritativeAdvanceInvoiced)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Total cobrado:</span>{' '}
                      <strong className="inv-money" style={{ color: (booking.totalCollected || 0) > 0 ? '#166534' : undefined }}>
                        {formatCurrencyES(booking.totalCollected || 0)}
                      </strong>
                    </div>
                  </div>
                  {econSummary.isPlatformChannel && (
                    <div
                      data-testid="platform-economic-breakdown"
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.5rem 0.7rem',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'white',
                        border: '1px solid var(--color-border)',
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                        gap: '0.5rem',
                        fontSize: '0.78rem'
                      }}
                    >
                      <div>
                        <span style={{ color: 'var(--color-text-muted)' }}>Bruto alojamiento (factura):</span>{' '}
                        <strong className="inv-money">{formatCurrencyES(econSummary.grossAmount)}</strong>
                      </div>
                      <div>
                        <span style={{ color: 'var(--color-text-muted)' }}>Comisión {channelObj.name} (interno):</span>{' '}
                        <strong className="inv-money" style={{ color: '#9a3412' }}>
                          {formatCurrencyES(econSummary.channelCommission)}
                          {econSummary.commissionRatePct > 0 ? ` (${econSummary.commissionRatePct}%)` : ''}
                        </strong>
                      </div>
                      <div>
                        <span style={{ color: 'var(--color-text-muted)' }}>Liquidación neta:</span>{' '}
                        <strong className="inv-money" style={{ color: '#0369a1' }}>
                          {formatCurrencyES(econSummary.netIncome)}
                        </strong>
                        {econSummary.platformPayoutDate && (
                          <span style={{ color: 'var(--color-text-muted)' }}> ({formatDateES(econSummary.platformPayoutDate)})</span>
                        )}
                      </div>
                    </div>
                  )}
                  {Number(booking.totalAmount || 0) <= 0 && (
                    <div
                      data-testid="zero-amount-booking-notice"
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.5rem 0.7rem',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: '#fffbeb',
                        border: '1px solid #fcd34d',
                        color: '#92400e',
                        fontSize: '0.78rem',
                        fontWeight: 600
                      }}
                    >
                      Esta reserva carece de importe económico registrado (0,00 €). Introduce el importe total mediante el campo de importe (opción «Editar») para preparar una factura íntegra.
                    </div>
                  )}
                  {Number(nightsVal) > 30 && (
                    <div
                      data-testid="over-30-nights-notice"
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.5rem 0.7rem',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: '#eff6ff',
                        border: '1px solid #93c5fd',
                        color: '#1e40af',
                        fontSize: '0.78rem',
                        fontWeight: 600
                      }}
                    >
                      Estancia superior a 30 noches ({nightsVal} noches): se aplica automáticamente la exención de IVA (art. 20.Uno.23.º LIVA, sin servicios hoteleros). Puedes revisarlo manualmente si corresponde otro tratamiento.
                    </div>
                  )}
                  {hasTransitionalPreDecPayment && (
                    <div
                      data-testid="transitional-regime-notice"
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.55rem 0.75rem',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: '#fffbeb',
                        border: '1px solid #f59e0b',
                        color: '#92400e',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.5rem'
                      }}
                    >
                      <span>
                        Régimen transitorio AEAT (17/12/2026): esta reserva tiene cobros anteriores al {formatDateES(billingStartDate)} que conservan la exención de IVA (devengo en fecha de cobro); el resto tributa al 10 %.
                      </span>
                      {!isRectifying && invoiceKind !== INVOICE_KINDS.ADVANCE && preStartUninvoicedTotal > 0 && !useMixedLines && (
                        <button
                          type="button"
                          onClick={activateMixedPreStartSplit}
                          data-testid="activate-mixed-tax-btn"
                          style={{
                            padding: '0.35rem 0.68rem',
                            borderRadius: 'var(--radius-sm)',
                            border: 'none',
                            backgroundColor: headerBg,
                            color: 'white',
                            fontWeight: 700,
                            fontSize: '0.75rem',
                            cursor: 'pointer'
                          }}
                        >
                          Aplicar desglose mixto ({formatCurrencyES(preStartUninvoicedTotal)} exento + resto 10 %)
                        </button>
                      )}
                    </div>
                  )}
                  {hasConfirmedAdvances && (
                    <div
                      data-testid="existing-advances-final-notice"
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.5rem 0.7rem',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: '#eff6ff',
                        border: '1px solid #93c5fd',
                        color: '#1e40af',
                        fontSize: '0.78rem',
                        fontWeight: 600
                      }}
                    >
                      Ya constan anticipos facturados ({formatCurrencyES(authoritativeAdvanceInvoiced)}) para esta reserva. Se selecciona automáticamente «Factura final» y no procede emitir una factura íntegra para evitar duplicar bases imponibles e IVA.
                    </div>
                  )}
                </div>
              )}

              {/* 2. Modalidad y Cálculo Económico */}
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: headerBg, marginBottom: '0.8rem' }}>
                  <Calculator size={16} /> Modalidad fiscal y cálculo económico
                </div>

                {isRectifying && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--color-border)' }}>
                    <div>
                      <label style={labelStyle} htmlFor="inv-rect-type">Tipo de rectificación</label>
                      <select
                        id="inv-rect-type"
                        value={rectificationType}
                        data-testid="rectification-type-select"
                        onChange={(e) => {
                          const nextType = e.target.value;
                          setRectificationType(nextType);
                          if (nextType === RECTIFICATION_TYPES.TOTAL_REVERSAL) {
                            setAmountInput(String(effTotal));
                          } else if (nextType === RECTIFICATION_TYPES.FISCAL_DATA) {
                            setAmountInput('0');
                          } else if (nextType === RECTIFICATION_TYPES.VAT_CORRECTION) {
                            setAmountInput(String(effTotal));
                          } else {
                            // Reducción parcial e incremento: inicialmente vacío
                            setAmountInput('');
                          }
                          clearFieldError('amount');
                        }}
                        style={inputStyle}
                      >
                        <option value={RECTIFICATION_TYPES.PARTIAL_REDUCTION}>Rectificación económica parcial (reducción)</option>
                        <option value={RECTIFICATION_TYPES.TOTAL_REVERSAL}>Rectificación económica total (anulación saldo)</option>
                        <option value={RECTIFICATION_TYPES.AMOUNT_INCREASE}>Incremento del importe facturado (+)</option>
                        <option value={RECTIFICATION_TYPES.FISCAL_DATA}>Corrección de datos fiscales (importe 0,00 €)</option>
                        <option value={RECTIFICATION_TYPES.VAT_CORRECTION}>Corrección del tratamiento / tipo de IVA</option>
                      </select>
                    </div>

                    <div>
                      <label style={labelStyle} htmlFor="inv-rect-mode">Modalidad de rectificación</label>
                      <select
                        id="inv-rect-mode"
                        value={rectificationMode}
                        data-testid="rectification-mode-select"
                        onChange={(e) => {
                          const nextMode = e.target.value;
                          setRectificationMode(nextMode);
                          if (
                            rectificationType === RECTIFICATION_TYPES.PARTIAL_REDUCTION ||
                            rectificationType === RECTIFICATION_TYPES.AMOUNT_INCREASE
                          ) {
                            setAmountInput('');
                            clearFieldError('amount');
                          }
                        }}
                        style={inputStyle}
                      >
                        <option value={RECTIFICATION_MODES.DIFFERENCES}>Por diferencias (refleja la variación)</option>
                        <option value={RECTIFICATION_MODES.SUBSTITUTION}>Por sustitución (indica el nuevo total final)</option>
                      </select>
                    </div>

                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={labelStyle} htmlFor="inv-rect-reason">
                        Motivo de rectificación <span style={{ color: '#dc2626' }}>*</span>
                      </label>
                      <input
                        id="inv-rect-reason"
                        type="text"
                        value={rectificationReason}
                        data-testid="rectification-reason-input"
                        placeholder="Ej.: Descuento acordado por incidencia en la estancia / Corrección de NIF del cliente"
                        onChange={(e) => {
                          setRectificationReason(e.target.value);
                          clearFieldError('rectificationReason');
                        }}
                        style={getFieldStyle('rectificationReason')}
                      />
                      {fieldErrors.rectificationReason && (
                        <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.2rem' }}>
                          {fieldErrors.rectificationReason}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                  <div>
                    <label style={labelStyle} htmlFor="inv-kind">Naturaleza de la factura</label>
                    <select
                      id="inv-kind"
                      value={invoiceKind}
                      disabled={isRectifying}
                      onChange={(e) => {
                        const nextKind = e.target.value;
                        setInvoiceKind(nextKind);
                        if (nextKind === INVOICE_KINDS.ADVANCE) {
                          setMixedLines(null);
                          if (eligibleAdvancePayments.length === 1) {
                            const p = eligibleAdvancePayments[0];
                            setSourcePaymentId(p.id);
                            setAmountInput(String(p.amount));
                            const effPayDate = p.paymentDate || '';
                            setCustomerPaymentDate(effPayDate);
                            if (effPayDate) {
                              setOperationDate(effPayDate);
                              setAccrualDate(effPayDate);
                              if (!taxManuallyOverridden) {
                                const autoAdv = determineAutomaticTaxTreatment({
                                  nights: nightsVal,
                                  accrualDate: effPayDate,
                                  billingStartDate,
                                  isAdvance: true
                                });
                                setTaxOption(autoAdv.taxOption);
                                setExemptionReason(autoAdv.exemptionReason || '');
                              }
                            }
                          } else {
                            setSourcePaymentId('');
                            setAmountInput('');
                          }
                          setIsAmountLocked(false);
                        } else if (booking?.totalAmount !== undefined) {
                          setSourcePaymentId('');
                          setAmountInput(String(booking.totalAmount));
                          const stayOpDate = checkInVal || todayISO;
                          setOperationDate(stayOpDate);
                          setAccrualDate(stayOpDate);
                          if (!taxManuallyOverridden) {
                            const autoStay = determineAutomaticTaxTreatment({
                              nights: nightsVal,
                              accrualDate: stayOpDate,
                              billingStartDate,
                              isAdvance: false
                            });
                            setTaxOption(autoStay.taxOption);
                            setExemptionReason(autoStay.exemptionReason || '');
                          }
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
                      style={isRectifying ? getFieldStyle('kind', true) : inputStyle}
                    >
                      {isRectifying ? (
                        <option value={INVOICE_KINDS.RECTIFYING}>Rectificativa</option>
                      ) : (
                        <>
                          <option value={INVOICE_KINDS.FULL} disabled={hasConfirmedAdvances}>
                            {hasConfirmedAdvances
                              ? 'Íntegra (no disponible: existen anticipos facturados)'
                              : 'Íntegra'}
                          </option>
                          <option value={INVOICE_KINDS.ADVANCE}>Anticipo</option>
                          <option value={INVOICE_KINDS.FINAL}>Final (descuenta anticipo)</option>
                        </>
                      )}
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
                      <option value={INVOICE_FORMATS.SIMPLIFIED}>Simplificada (hasta {formatCurrencyES(simplifiedLimitEur)})</option>
                      <option value={INVOICE_FORMATS.COMPLETE}>Completa (con NIF y domicilio)</option>
                    </select>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-tax-option">Tratamiento e IVA</label>
                    <select
                      id="inv-tax-option"
                      value={taxOption}
                      disabled={useMixedLines}
                      onChange={(e) => {
                        const nextTax = e.target.value;
                        setTaxOption(nextTax);
                        const isOverriding = nextTax !== currentAutoTaxRule.taxOption;
                        setTaxManuallyOverridden(isOverriding);
                        if (!isOverriding) {
                          setTaxOverrideReason('');
                          setExemptionReason(currentAutoTaxRule.exemptionReason || '');
                        }
                      }}
                      style={useMixedLines ? getFieldStyle('tax', true) : inputStyle}
                    >
                      <option value="10">Gravada — IVA 10 %</option>
                      <option value="21">Gravada — IVA 21 %</option>
                      <option value="0">Gravada — Tipo 0 % (no sustituye exención)</option>
                      <option value="exempt">Operación exenta de IVA (requiere referencia)</option>
                      <option value="not_subject">Operación no sujeta a IVA (requiere referencia)</option>
                    </select>
                  </div>
                </div>

                {/* Indicador de regla automática de IVA y revisión manual justificada */}
                {!isRectifying && !useMixedLines && (
                  <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginBottom: '0.65rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.45rem' }}>
                    <span>
                      Regla automática AEAT: <strong style={{ color: 'var(--color-text)' }}>{currentAutoTaxRule.ruleLabel}</strong>
                    </span>
                    {taxManuallyOverridden && (
                      <span style={{ color: '#9a3412', fontWeight: 700 }}>
                        Revisión manual activa
                      </span>
                    )}
                  </div>
                )}

                {!isRectifying && !useMixedLines && taxManuallyOverridden && (
                  <div style={{ marginBottom: '0.75rem' }}>
                    <label style={labelStyle} htmlFor="inv-tax-override-reason">
                      Motivo de revisión manual del IVA (recomendado para trazabilidad)
                    </label>
                    <input
                      id="inv-tax-override-reason"
                      type="text"
                      value={taxOverrideReason}
                      placeholder="Ej.: Servicios hoteleros adicionales prestados / Criterio expreso de gestoría"
                      onChange={(e) => setTaxOverrideReason(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                )}

                {/* Editor de factura mixta (distintos tratamientos fiscales en una misma factura) */}
                {useMixedLines && (
                  <div
                    data-testid="mixed-tax-lines-editor"
                    style={{
                      backgroundColor: '#f8fafc',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.75rem 0.85rem',
                      marginBottom: '0.75rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.55rem'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
                      <strong style={{ fontSize: '0.8rem', color: headerBg }}>
                        Desglose mixto por tramo fiscal ({mixedLines.length} líneas)
                      </strong>
                      <button
                        type="button"
                        onClick={() => setMixedLines(null)}
                        style={{
                          padding: '0.25rem 0.55rem',
                          borderRadius: '6px',
                          border: '1px solid var(--color-border)',
                          backgroundColor: 'white',
                          color: 'var(--color-text-muted)',
                          fontSize: '0.73rem',
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        Volver a factura de una sola línea
                      </button>
                    </div>
                    {mixedLines.map((ln, idx) => (
                      <div
                        key={idx}
                        style={{
                          backgroundColor: 'white',
                          border: '1px solid var(--color-border)',
                          borderRadius: '6px',
                          padding: '0.55rem 0.65rem',
                          display: 'grid',
                          gridTemplateColumns: '2fr 1fr 1fr',
                          gap: '0.5rem',
                          alignItems: 'end'
                        }}
                      >
                        <div>
                          <label style={labelStyle}>Concepto línea {idx + 1}</label>
                          <input
                            type="text"
                            value={ln.concept}
                            onChange={(e) =>
                              setMixedLines((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, concept: e.target.value } : item))
                              )
                            }
                            style={inputStyle}
                          />
                        </div>
                        <div>
                          <label style={labelStyle}>Régimen IVA</label>
                          <select
                            value={ln.taxTreatment === TAX_TREATMENTS.EXEMPT ? 'exempt' : String(ln.vatRate)}
                            onChange={(e) => {
                              const v = e.target.value;
                              setMixedLines((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        taxTreatment: v === 'exempt' ? TAX_TREATMENTS.EXEMPT : TAX_TREATMENTS.TAXABLE,
                                        vatRate: v === 'exempt' ? 0 : Number(v)
                                      }
                                    : item
                                )
                              );
                            }}
                            style={inputStyle}
                          >
                            <option value="exempt">Exenta (0 %)</option>
                            <option value="10">Gravada 10 %</option>
                            <option value="21">Gravada 21 %</option>
                          </select>
                        </div>
                        <div>
                          <label style={labelStyle}>Importe (€)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={ln.amount}
                            onChange={(e) =>
                              setMixedLines((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, amount: e.target.value } : item))
                              )
                            }
                            style={inputStyle}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Aviso de límite de factura simplificada (art. 4 RD 1619/2012) */}
                {!isRectifying &&
                  invoiceFormat === INVOICE_FORMATS.SIMPLIFIED &&
                  calc.totalAmount > simplifiedLimitEur + 0.001 && (
                    <div
                      data-testid="simplified-limit-warning"
                      style={{
                        backgroundColor: '#fffbeb',
                        border: '1.5px solid #f59e0b',
                        borderRadius: 'var(--radius-sm)',
                        padding: '0.68rem 0.85rem',
                        marginBottom: '0.75rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.6rem',
                        flexWrap: 'wrap',
                        fontSize: '0.79rem',
                        color: '#92400e',
                        fontWeight: 600
                      }}
                    >
                      <span>
                        El importe ({formatCurrencyES(calc.totalAmount)}) supera el límite vigente de factura simplificada ({formatCurrencyES(simplifiedLimitEur)} IVA incluido). Corresponde emitir Factura completa.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setInvoiceFormat(INVOICE_FORMATS.COMPLETE);
                          clearFieldError('invoiceFormat');
                        }}
                        data-testid="switch-to-complete-btn"
                        style={{
                          padding: '0.38rem 0.72rem',
                          borderRadius: 'var(--radius-sm)',
                          border: 'none',
                          backgroundColor: headerBg,
                          color: 'white',
                          fontWeight: 700,
                          fontSize: '0.77rem',
                          cursor: 'pointer'
                        }}
                      >
                        Cambiar a factura completa
                      </button>
                    </div>
                  )}

                {/* Selector de cobro efectivo para Factura de Anticipo (F4.3) */}
                {!isRectifying && invoiceKind === INVOICE_KINDS.ADVANCE && (
                  <div
                    data-testid="advance-payment-picker"
                    style={{
                      backgroundColor: eligibleAdvancePayments.length > 0 ? '#f0fdf4' : '#fffbeb',
                      border: `1px solid ${eligibleAdvancePayments.length > 0 ? '#86efac' : '#fcd34d'}`,
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.7rem 0.85rem',
                      marginBottom: '0.75rem'
                    }}
                  >
                    {eligibleAdvancePayments.length > 0 ? (
                      <>
                        <label style={labelStyle} htmlFor="inv-source-payment">
                          Cobro efectivo asociado a este anticipo <span style={{ color: '#dc2626' }}>*</span>
                        </label>
                        <select
                          id="inv-source-payment"
                          value={sourcePaymentId}
                          data-testid="source-payment-select"
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setSourcePaymentId(nextId);
                            clearFieldError('sourcePayment');
                            const matched = eligibleAdvancePayments.find((p) => p.id === nextId);
                            if (matched) {
                              setAmountInput(String(matched.amount));
                              const effPayDate = matched.paymentDate || '';
                              setCustomerPaymentDate(effPayDate);
                              if (effPayDate) {
                                setOperationDate(effPayDate);
                                setAccrualDate(effPayDate);
                                if (!taxManuallyOverridden) {
                                  const autoAdv = determineAutomaticTaxTreatment({
                                    nights: nightsVal,
                                    accrualDate: effPayDate,
                                    billingStartDate,
                                    isAdvance: true
                                  });
                                  setTaxOption(autoAdv.taxOption);
                                  setExemptionReason(autoAdv.exemptionReason || '');
                                }
                              }
                            } else {
                              setAmountInput('');
                            }
                          }}
                          style={getFieldStyle('sourcePayment')}
                        >
                          <option value="">Selecciona un cobro registrado...</option>
                          {eligibleAdvancePayments.map((p) => (
                            <option key={p.id} value={p.id}>
                              {formatCurrencyES(p.amount)} · {p.paymentMethodLabel} ({formatDateES(p.paymentDate)})
                              {p.notes ? ` — ${p.notes}` : ''}
                            </option>
                          ))}
                        </select>
                        {fieldErrors.sourcePayment && (
                          <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.2rem' }}>
                            {fieldErrors.sourcePayment}
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: '0.79rem', color: '#92400e', fontWeight: 600 }}>
                        No hay cobros de cliente registrados pendientes de facturar para esta reserva. Cierra este asistente y pulsa «Registrar cobro» antes de emitir la factura de anticipo (el anticipo solicitado no se considera cobrado automáticamente).
                      </div>
                    )}
                  </div>
                )}

                {/* Desglose de anticipos previos para Factura Final (F4.3) */}
                {!isRectifying && invoiceKind === INVOICE_KINDS.FINAL && (
                  <div
                    data-testid="final-prior-advances-box"
                    style={{
                      backgroundColor: '#f8fafc',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.7rem 0.85rem',
                      marginBottom: '0.75rem',
                      fontSize: '0.79rem'
                    }}
                  >
                    <div style={{ fontWeight: 700, color: headerBg, marginBottom: '0.3rem' }}>
                      Anticipos previamente facturados ({priorAdvancesList.length})
                    </div>
                    {priorAdvancesList.length === 0 ? (
                      <div style={{ color: 'var(--color-text-muted)' }}>
                        No constan facturas de anticipo emitidas previamente para esta reserva.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                        {priorAdvancesList.map((adv) => (
                          <div key={adv.id || adv.simNumber} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                            <span>
                              <strong style={{ fontFamily: 'monospace' }}>{adv.simNumber}</strong> ({formatDateES(adv.issueDate)})
                              {adv.hasRectifications ? ' · ajustado por rectificativa' : ''}
                            </span>
                            <strong className="inv-money">-{formatCurrencyES(adv.netTotal)}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                    {calc.valid && calc.totalAmount <= 0 && (
                      <div style={{ marginTop: '0.45rem', color: '#166534', fontWeight: 700 }}>
                        La reserva ya está totalmente facturada mediante anticipos. No se emite otra factura económica (tratamiento documental final pendiente de validación fiscal).
                      </div>
                    )}
                  </div>
                )}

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
                        const rawVal = e.target.value;
                        setAmountInput(rawVal);
                        clearFieldError('amount');
                        if (!isRectifying && invoiceFormat === INVOICE_FORMATS.SIMPLIFIED) {
                          const parsed = Number(String(rawVal).replace(',', '.'));
                          if (Number.isFinite(parsed) && parsed > simplifiedLimitEur + 0.001) {
                            setInvoiceFormat(INVOICE_FORMATS.COMPLETE);
                            clearFieldError('invoiceFormat');
                          }
                        }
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
                      readOnly
                      value={previouslyInvoicedAdvance}
                      style={getFieldStyle('prevAdv', true)}
                      title="Calculado automáticamente a partir de facturas de anticipo emitidas (excluye borradores y cobros sin facturar)"
                    />
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-issue-date">Fecha de expedición (real)</label>
                    <input
                      id="inv-issue-date"
                      type="date"
                      max={todayISO}
                      value={issueDate}
                      onChange={(e) => {
                        setIssueDate(e.target.value);
                        clearFieldError('issueDate');
                      }}
                      style={getFieldStyle('issueDate')}
                    />
                    {fieldErrors.issueDate && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.2rem' }}>
                        {fieldErrors.issueDate}
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-op-date">Fecha de operación</label>
                    <input id="inv-op-date" type="date" value={operationDate} onChange={(e) => setOperationDate(e.target.value)} style={inputStyle} />
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="inv-accrual-date">Fecha de devengo</label>
                    <input
                      id="inv-accrual-date"
                      type="date"
                      value={accrualDate}
                      onChange={(e) => {
                        const nextAcc = e.target.value;
                        setAccrualDate(nextAcc);
                        if (!taxManuallyOverridden && !useMixedLines) {
                          const autoT = determineAutomaticTaxTreatment({
                            nights: nightsVal,
                            accrualDate: nextAcc,
                            billingStartDate,
                            isAdvance: invoiceKind === INVOICE_KINDS.ADVANCE
                          });
                          setTaxOption(autoT.taxOption);
                          setExemptionReason(autoT.exemptionReason || '');
                        }
                      }}
                      style={inputStyle}
                    />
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

                {(taxOption === 'exempt' || taxOption === 'not_subject') && (
                  <div style={{ marginBottom: '0.75rem' }}>
                    <label style={labelStyle} htmlFor="inv-exempt-reason">
                      {taxOption === 'not_subject'
                        ? 'Referencia normativa de operación no sujeta'
                        : 'Referencia normativa de exención de IVA'}{' '}
                      <span style={{ color: '#dc2626' }}>*</span>
                    </label>
                    <input
                      id="inv-exempt-reason"
                      type="text"
                      value={exemptionReason}
                      placeholder={
                        taxOption === 'not_subject'
                          ? 'Ej.: Operación no sujeta conforme al art. 7 / art. 78.Tres.1.º Ley 37/1992 (LIVA)'
                          : 'Ej.: Operación exenta conforme al art. 20.Uno.23.º Ley 37/1992 (LIVA)'
                      }
                      onChange={(e) => {
                        setExemptionReason(e.target.value);
                        clearFieldError('exemptionReason');
                      }}
                      style={getFieldStyle('exemptionReason')}
                    />
                    {fieldErrors.exemptionReason && (
                      <div style={{ fontSize: '0.73rem', color: '#dc2626', marginTop: '0.2rem' }}>
                        {fieldErrors.exemptionReason}
                      </div>
                    )}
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.45rem', marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: headerBg }}>
                    <User size={16} /> {isProd ? 'Datos fiscales del cliente' : 'Datos fiscales del cliente (ficticios)'}
                  </div>
                  {invoiceFormat === INVOICE_FORMATS.SIMPLIFIED && (
                    <span style={{ fontSize: '0.72rem', fontWeight: 600, backgroundColor: '#f0fdf4', color: '#166534', padding: '2px 8px', borderRadius: '999px' }}>
                      Opcionales en factura simplificada
                    </span>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '0.7rem' }}>
                  <div>
                    <label style={labelStyle} htmlFor="cust-name">
                      Nombre / Razón social {invoiceFormat === INVOICE_FORMATS.COMPLETE ? '*' : '(opcional en simplificada)'}
                    </label>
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

              {/* 4. Opciones fiscales avanzadas (plegable para simplificar el flujo habitual) */}
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.8rem 0.95rem' }}>
                <button
                  type="button"
                  onClick={() => setShowAdvancedOptions((v) => !v)}
                  data-testid="toggle-advanced-options-btn"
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
                    fontSize: '0.85rem'
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Building2 size={16} /> Opciones avanzadas (criterio IVA, fechas de cobro/liquidación y emisor)
                  </span>
                  <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                    {showAdvancedOptions ? 'Ocultar' : 'Mostrar'}
                  </span>
                </button>
                {showAdvancedOptions && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '0.7rem', marginTop: '0.8rem' }}>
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
                      <label style={labelStyle}>Fecha real de cobro del cliente</label>
                      <input
                        type="date"
                        value={customerPaymentDate}
                        onChange={(e) => setCustomerPaymentDate(e.target.value)}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>Fecha de liquidación bancaria de plataforma</label>
                      <input
                        type="date"
                        value={platformPayoutDate}
                        onChange={(e) => setPlatformPayoutDate(e.target.value)}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>Titular / Razón social emisor</label>
                      <input type="text" value={issuer.name} onChange={(e) => setIssuer((p) => ({ ...p, name: e.target.value }))} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>NIF / CIF emisor</label>
                      <input type="text" value={issuer.taxId} onChange={(e) => setIssuer((p) => ({ ...p, taxId: e.target.value }))} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>Domicilio fiscal emisor</label>
                      <input type="text" value={issuer.address} onChange={(e) => setIssuer((p) => ({ ...p, address: e.target.value }))} style={inputStyle} />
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
            onClick={handleSafeClose}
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
                  {resolvedBookingId && onSaveCustomer && (
                    <button
                      type="button"
                      onClick={handleSaveCustomerClick}
                      disabled={isSavingCustomer || isSavingDraft || isConfirming}
                      data-testid="save-customer-btn"
                      style={{
                        padding: '0.55rem 0.95rem',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--color-border)',
                        backgroundColor: hasUnsavedCustomerChanges ? '#f0fdf4' : 'white',
                        color: 'var(--color-primary)',
                        fontWeight: 600,
                        fontSize: '0.84rem',
                        cursor: isSavingCustomer || isSavingDraft || isConfirming ? 'not-allowed' : 'pointer',
                        opacity: isSavingCustomer || isSavingDraft || isConfirming ? 0.65 : 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <User size={15} /> {isSavingCustomer ? 'Guardando datos...' : 'Guardar datos del cliente'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveDraftClick}
                    disabled={isSavingDraft || isConfirming}
                    data-testid="save-draft-btn"
                    style={{
                      padding: '0.55rem 0.95rem',
                      borderRadius: 'var(--radius-sm)',
                      border: `1px solid ${headerBg}`,
                      backgroundColor: 'white',
                      color: headerBg,
                      fontWeight: 600,
                      fontSize: '0.84rem',
                      cursor: isSavingDraft || isConfirming ? 'not-allowed' : 'pointer',
                      opacity: isSavingDraft || isConfirming ? 0.65 : 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Save size={15} /> {isSavingDraft ? 'Guardando...' : 'Guardar borrador'}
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
                    <Eye size={15} /> {isProd ? 'Vista previa' : 'Vista previa simulada'}
                  </button>
                </>
              )}

              {showIssueConfirm ? (
                <div
                  data-testid="confirm-issue-dialog"
                  style={{
                    width: '100%',
                    backgroundColor: '#fffbeb',
                    border: '1.5px solid #f59e0b',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.75rem 0.9rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.55rem'
                  }}
                >
                  <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#92400e' }}>
                    {isRectifying
                      ? `¿Confirmar factura rectificativa para ${customer.name || 'el cliente'} (efecto neto ${formatCurrencyES(calc.totalAmount)})?`
                      : isProd
                        ? `¿Confirmar factura para ${customer.name || 'el cliente'} por ${formatCurrencyES(calc.totalAmount)}?`
                        : `¿Confirmar factura de prueba para ${customer.name || 'el cliente'} por ${formatCurrencyES(calc.totalAmount)}?`}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#78350f', lineHeight: 1.45 }}>
                    {isProd
                      ? isRectifying
                        ? 'Se asignará numeración fiscal rectificativa definitiva, se generará el PDF en almacenamiento privado y la factura original permanecerá inmutable.'
                        : 'Se asignará numeración fiscal definitiva, se generará el PDF en almacenamiento privado y el documento confirmado no podrá editarse ni eliminarse.'
                      : isRectifying
                        ? 'Se asignará numeración independiente de rectificativa (SIM-R-...), se generará el PDF oficial de pruebas en almacenamiento privado y la factura original permanecerá inmutable.'
                        : 'Se asignará numeración secuencial de simulación (sin validez fiscal), se generará el PDF oficial de pruebas en almacenamiento privado y el documento confirmado no podrá editarse ni eliminarse.'}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setShowIssueConfirm(false)}
                      disabled={isConfirming}
                      data-testid="cancel-issue-confirm-btn"
                      style={{
                        padding: '0.48rem 0.85rem',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'white',
                        color: 'var(--color-text)',
                        fontWeight: 600,
                        fontSize: '0.82rem',
                        cursor: isConfirming ? 'not-allowed' : 'pointer'
                      }}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmSimClick}
                      disabled={isConfirming}
                      data-testid="execute-issue-confirm-btn"
                      style={{
                        padding: '0.48rem 0.95rem',
                        borderRadius: 'var(--radius-sm)',
                        border: 'none',
                        backgroundColor: headerBg,
                        color: 'white',
                        fontWeight: 700,
                        fontSize: '0.82rem',
                        cursor: isConfirming ? 'not-allowed' : 'pointer',
                        opacity: isConfirming ? 0.65 : 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <CheckCircle2 size={15} /> {isConfirming ? 'Emitiendo y generando PDF...' : isProd ? 'Sí, confirmar factura' : 'Sí, confirmar factura de prueba'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestConfirmIssue}
                  disabled={isConfirming || isSavingDraft}
                  data-testid="confirm-sim-btn"
                  style={{
                    padding: '0.55rem 1.05rem',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    backgroundColor: headerBg,
                    color: 'white',
                    fontWeight: 700,
                    fontSize: '0.84rem',
                    cursor: isConfirming || isSavingDraft ? 'not-allowed' : 'pointer',
                    opacity: isConfirming || isSavingDraft ? 0.65 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <CheckCircle2 size={15} /> {isRectifying ? 'Confirmar factura rectificativa' : isProd ? 'Confirmar factura' : 'Confirmar factura de prueba'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default InvoicePrepModal;
