/**
 * Motor puro de cálculo económico y utilidades de formato para Facturación (Fase F1 — Simulación).
 * - Aritmética exacta en céntimos enteros para evitar errores de coma flotante.
 * - Redondeo explícito Half-Away-From-Zero a 2 decimales (céntimos).
 * - Distingue IVA incluido vs. IVA añadido, tipos 10% / 21% / 0%, y operaciones exentas.
 * - Nunca utiliza el ingreso neto de plataformas (Booking/Airbnb) como base automática.
 */

export const PRICING_MODES = {
  VAT_INCLUDED: 'vat_included',
  VAT_EXCLUDED: 'vat_excluded'
};

export const TAX_TREATMENTS = {
  TAXABLE: 'taxable',
  TAXABLE_ZERO: 'taxable_zero',
  EXEMPT: 'exempt',
  NOT_SUBJECT: 'not_subject'
};

export const LEGACY_SIMPLIFIED_LIMIT_EUR = 400;
export const DEFAULT_SIMPLIFIED_LIMIT_EUR = 3000;
export const EXTENDED_SIMPLIFIED_LIMIT_EUR = 3000;
export const TRANSITIONAL_VAT_START_DATE = '2026-12-01';
export const LONG_STAY_EXEMPT_NIGHTS_THRESHOLD = 30;

export const EXEMPTION_REASONS = {
  LONG_STAY_OVER_30_NIGHTS:
    'Arrendamiento de vivienda superior a 30 noches sin servicios complementarios propios de hostelería, exento de IVA conforme al art. 20.Uno.23.º Ley 37/1992 (LIVA).',
  PRE_START_ACCRUAL_EXEMPT:
    'Operación exenta de IVA conforme al art. 20.Uno.23.º Ley 37/1992 (LIVA): devengo anterior al 01/12/2026 sin servicios complementarios de hostelería.',
  PRE_START_ADVANCE_EXEMPT:
    'Anticipo efectivamente cobrado antes del 01/12/2026 en operación anteriormente exenta (devengo en fecha de cobro, art. 75.Dos y art. 20.Uno.23.º LIVA).'
};

export const INVOICE_KINDS = {
  ADVANCE: 'advance',
  FINAL: 'final',
  FULL: 'full',
  RECTIFYING: 'rectifying'
};

export const INVOICE_FORMATS = {
  COMPLETE: 'complete',
  SIMPLIFIED: 'simplified'
};

export const RECTIFICATION_MODES = {
  DIFFERENCES: 'differences',
  SUBSTITUTION: 'substitution'
};

export const RECTIFICATION_TYPES = {
  TOTAL_REVERSAL: 'total_reversal',
  PARTIAL_REDUCTION: 'partial_reduction',
  AMOUNT_INCREASE: 'amount_increase',
  FISCAL_DATA: 'fiscal_data',
  VAT_CORRECTION: 'vat_correction'
};

/**
 * Redondea un número de céntimos con criterio Half-Away-From-Zero (estándar comercial/fiscal).
 */
export function roundCents(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.sign(value) * Math.floor(Math.abs(value) + 0.5 + 1e-12);
}

export function eurosToCents(euros) {
  const num = typeof euros === 'string' ? Number(euros.replace(',', '.').trim()) : Number(euros);
  if (!Number.isFinite(num)) return NaN;
  return roundCents(num * 100);
}

export function centsToEuros(cents) {
  return Number((cents / 100).toFixed(2));
}

/**
 * Formatea importes en formato es-ES con 2 decimales y separador de miles siempre activo.
 */
export function formatCurrencyES(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '0,00 €';
  const formatted = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: 'always'
  }).format(num);
  return `${formatted} €`;
}

/**
 * Formatea una fecha ISO (YYYY-MM-DD o ISO timestamp) a DD/MM/AAAA sin alterar el dato interno.
 */
export function formatDateES(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '—';
  const datePart = isoDate.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Formatea una fecha y hora ISO a DD/MM/AAAA HH:mm.
 */
export function formatDateTimeES(isoDateTime) {
  if (!isoDateTime) return '—';
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return formatDateES(String(isoDateTime));
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

/**
 * Genera el concepto predeterminado editable para una factura de alojamiento rural.
 */
export function buildDefaultInvoiceConcept({
  houseName = 'Alojamiento rural',
  checkIn = '',
  checkOut = '',
  nights = 1,
  invoiceKind = INVOICE_KINDS.FULL
} = {}) {
  const nightsNum = Number(nights) || 1;
  const nightsLabel = `${nightsNum} ${nightsNum === 1 ? 'noche' : 'noches'}`;
  const datesLabel =
    checkIn && checkOut
      ? `, del ${formatDateES(checkIn)} al ${formatDateES(checkOut)} (${nightsLabel})`
      : '';

  if (invoiceKind === INVOICE_KINDS.ADVANCE) {
    return `Anticipo de reserva — alojamiento rural en ${houseName}${datesLabel}.`;
  }
  return `Alojamiento rural de alquiler íntegro en ${houseName}${datesLabel}.`;
}

/**
 * Determina el tratamiento automático de IVA según criterios AEAT (FAQs 17/12/2026):
 * - Devengo < 01/12/2026 (sin servicios hoteleros): Exento (0 %).
 * - Estancia > 30 noches sin servicios hoteleros: Exento (0 %).
 * - Estancia turística <= 30 noches con devengo >= 01/12/2026: Gravada IVA 10 %.
 */
export function determineAutomaticTaxTreatment({
  nights = 1,
  accrualDate = '',
  billingStartDate = TRANSITIONAL_VAT_START_DATE,
  hasHotelServices = false,
  isAdvance = false
} = {}) {
  const effectiveStart =
    typeof billingStartDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(billingStartDate.slice(0, 10))
      ? billingStartDate.slice(0, 10)
      : TRANSITIONAL_VAT_START_DATE;
  const effAccrual =
    typeof accrualDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(accrualDate.slice(0, 10))
      ? accrualDate.slice(0, 10)
      : '';
  const nightsNum = Number(nights) || 0;

  if (!hasHotelServices && effAccrual && effAccrual < effectiveStart) {
    return {
      taxOption: 'exempt',
      taxTreatment: TAX_TREATMENTS.EXEMPT,
      vatRate: 0,
      exemptionReason: isAdvance
        ? EXEMPTION_REASONS.PRE_START_ADVANCE_EXEMPT
        : EXEMPTION_REASONS.PRE_START_ACCRUAL_EXEMPT,
      ruleCode: isAdvance ? 'PRE_START_ADVANCE_EXEMPT' : 'PRE_START_EXEMPT',
      ruleLabel: isAdvance
        ? `Exenta — anticipo cobrado antes del ${formatDateES(effectiveStart)}`
        : `Exenta — devengo anterior al ${formatDateES(effectiveStart)}`
    };
  }

  if (!hasHotelServices && nightsNum > LONG_STAY_EXEMPT_NIGHTS_THRESHOLD) {
    return {
      taxOption: 'exempt',
      taxTreatment: TAX_TREATMENTS.EXEMPT,
      vatRate: 0,
      exemptionReason: EXEMPTION_REASONS.LONG_STAY_OVER_30_NIGHTS,
      ruleCode: 'LONG_STAY_EXEMPT',
      ruleLabel: `Exenta — estancia superior a ${LONG_STAY_EXEMPT_NIGHTS_THRESHOLD} noches sin servicios hoteleros`
    };
  }

  return {
    taxOption: '10',
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10,
    exemptionReason: '',
    ruleCode: 'TOURIST_10',
    ruleLabel: `Gravada — IVA 10 % (alquiler turístico ≤ ${LONG_STAY_EXEMPT_NIGHTS_THRESHOLD} noches)`
  };
}

/**
 * Determina el formato de factura predeterminado (Simplificada hasta 3.000 € IVA incl., Completa si lo supera).
 */
export function resolveDefaultInvoiceFormat({
  totalAmount = 0,
  simplifiedLimitEur = DEFAULT_SIMPLIFIED_LIMIT_EUR,
  configuredDefault = INVOICE_FORMATS.SIMPLIFIED,
  isRectifying = false,
  origFormat = null
} = {}) {
  if (isRectifying) {
    return origFormat || INVOICE_FORMATS.COMPLETE;
  }
  const limit = Number(simplifiedLimitEur) > 0 ? Number(simplifiedLimitEur) : DEFAULT_SIMPLIFIED_LIMIT_EUR;
  const amountNum = Number(totalAmount) || 0;
  if (amountNum > limit + 0.001) {
    return INVOICE_FORMATS.COMPLETE;
  }
  return configuredDefault === INVOICE_FORMATS.COMPLETE
    ? INVOICE_FORMATS.COMPLETE
    : INVOICE_FORMATS.SIMPLIFIED;
}

/**
 * Calcula una factura con múltiples líneas que pueden tener distintos tratamientos fiscales
 * (p. ej. anticipo exento anterior al 01/12/2026 + resto gravado al 10 % IVA).
 * Garantiza aritmética exacta en céntimos y desglose por tipo impositivo.
 */
export function calculateMixedInvoiceLines(
  rawLines = [],
  { pricingMode = PRICING_MODES.VAT_INCLUDED, bookingGrossTotal = null, previouslyInvoicedAdvance = 0 } = {}
) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return {
      valid: false,
      error: 'Debes incluir al menos una línea fiscal válida.',
      taxBase: 0,
      vatRate: 0,
      vatAmount: 0,
      totalAmount: 0,
      previouslyInvoicedAdvance: 0,
      remainingAmount: 0,
      isExempt: false,
      isNotSubject: false,
      isMixed: false,
      lines: [],
      taxBreakdown: [],
      vatLabel: '0,00 €'
    };
  }

  let totalBaseCents = 0;
  let totalVatCents = 0;
  let totalCents = 0;
  const computedLines = [];
  const breakdownMap = new Map();

  for (let i = 0; i < rawLines.length; i++) {
    const ln = rawLines[i] || {};
    const lineAmountCents = eurosToCents(ln.amount);
    if (Number.isNaN(lineAmountCents) || lineAmountCents <= 0) {
      return {
        valid: false,
        error: `La línea ${i + 1} debe tener un importe válido mayor que 0.`,
        taxBase: 0,
        vatRate: 0,
        vatAmount: 0,
        totalAmount: 0,
        previouslyInvoicedAdvance: 0,
        remainingAmount: 0,
        isExempt: false,
        isNotSubject: false,
        isMixed: false,
        lines: [],
        taxBreakdown: [],
        vatLabel: '0,00 €'
      };
    }

    const tx = ln.taxTreatment || TAX_TREATMENTS.TAXABLE;
    const isExempt = tx === TAX_TREATMENTS.EXEMPT;
    const isNotSubject = tx === TAX_TREATMENTS.NOT_SUBJECT;
    const effRate =
      isExempt || isNotSubject || tx === TAX_TREATMENTS.TAXABLE_ZERO ? 0 : Number(ln.vatRate ?? 10);

    if (!Number.isFinite(effRate) || effRate < 0 || effRate > 100) {
      return {
        valid: false,
        error: `El tipo de IVA de la línea ${i + 1} no es válido.`,
        taxBase: 0,
        vatRate: 0,
        vatAmount: 0,
        totalAmount: 0,
        previouslyInvoicedAdvance: 0,
        remainingAmount: 0,
        isExempt: false,
        isNotSubject: false,
        isMixed: false,
        lines: [],
        taxBreakdown: [],
        vatLabel: '0,00 €'
      };
    }

    let baseCents = 0;
    let vatCents = 0;
    let lineTotalCents = 0;

    if (effRate === 0) {
      baseCents = lineAmountCents;
      vatCents = 0;
      lineTotalCents = lineAmountCents;
    } else if (pricingMode === PRICING_MODES.VAT_INCLUDED) {
      lineTotalCents = lineAmountCents;
      baseCents = roundCents(lineTotalCents / (1 + effRate / 100));
      vatCents = lineTotalCents - baseCents;
    } else {
      baseCents = lineAmountCents;
      vatCents = roundCents((baseCents * effRate) / 100);
      lineTotalCents = baseCents + vatCents;
    }

    totalBaseCents += baseCents;
    totalVatCents += vatCents;
    totalCents += lineTotalCents;

    const lineObj = {
      lineOrder: i + 1,
      concept: String(ln.concept || '').trim() || `Concepto ${i + 1}`,
      quantity: 1,
      taxTreatment: tx,
      vatRate: effRate,
      vatRateBps: Math.round(effRate * 100),
      exemptionReason: isExempt || isNotSubject ? String(ln.exemptionReason || '').trim() : '',
      accrualDate: ln.accrualDate || null,
      unitPriceCents: baseCents,
      taxBaseCents: baseCents,
      vatAmountCents: vatCents,
      totalCents: lineTotalCents,
      taxBase: centsToEuros(baseCents),
      vatAmount: centsToEuros(vatCents),
      totalAmount: centsToEuros(lineTotalCents)
    };
    computedLines.push(lineObj);

    const bKey = `${tx}:${effRate}`;
    const bucket = breakdownMap.get(bKey) || {
      taxTreatment: tx,
      vatRate: effRate,
      baseCents: 0,
      vatCents: 0,
      totalCents: 0
    };
    bucket.baseCents += baseCents;
    bucket.vatCents += vatCents;
    bucket.totalCents += lineTotalCents;
    breakdownMap.set(bKey, bucket);
  }

  const taxBreakdown = [...breakdownMap.values()].map((b) => ({
    taxTreatment: b.taxTreatment,
    vatRate: b.vatRate,
    taxBase: centsToEuros(b.baseCents),
    vatAmount: centsToEuros(b.vatCents),
    totalAmount: centsToEuros(b.totalCents),
    label:
      b.taxTreatment === TAX_TREATMENTS.EXEMPT
        ? 'Exenta de IVA'
        : b.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
          ? 'No sujeta a IVA'
          : `IVA ${b.vatRate} %`
  }));

  const isMixed = taxBreakdown.length > 1;
  const allExempt = taxBreakdown.length === 1 && taxBreakdown[0].taxTreatment === TAX_TREATMENTS.EXEMPT;
  const allNotSubject =
    taxBreakdown.length === 1 && taxBreakdown[0].taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
  const dominantTaxable = taxBreakdown.find((b) => b.taxTreatment === TAX_TREATMENTS.TAXABLE);
  const effectiveHeaderTreatment = dominantTaxable
    ? TAX_TREATMENTS.TAXABLE
    : taxBreakdown[0].taxTreatment;
  const effectiveHeaderVatRate = dominantTaxable ? dominantTaxable.vatRate : taxBreakdown[0].vatRate;

  const prevAdvCents = Math.max(0, eurosToCents(previouslyInvoicedAdvance || 0) || 0);
  let remainingCents = 0;
  if (bookingGrossTotal !== null && bookingGrossTotal !== undefined && bookingGrossTotal !== '') {
    const bkCents = eurosToCents(bookingGrossTotal);
    if (!Number.isNaN(bkCents) && bkCents >= 0) {
      remainingCents = Math.max(0, bkCents - (prevAdvCents + totalCents));
    }
  }

  const vatAmount = centsToEuros(totalVatCents);

  return {
    valid: true,
    error: null,
    taxBase: centsToEuros(totalBaseCents),
    vatRate: effectiveHeaderVatRate,
    vatAmount,
    totalAmount: centsToEuros(totalCents),
    previouslyInvoicedAdvance: centsToEuros(prevAdvCents),
    remainingAmount: centsToEuros(remainingCents),
    isExempt: allExempt,
    isNotSubject: allNotSubject,
    isMixed,
    taxTreatment: effectiveHeaderTreatment,
    pricingMode,
    lines: computedLines,
    taxBreakdown,
    vatLabel: allExempt
      ? 'Exento'
      : allNotSubject
        ? 'No sujeta'
        : formatCurrencyES(vatAmount)
  };
}

/**
 * Calcula base imponible, cuota de IVA, total, deducción de anticipos y saldo restante.
 */
export function calculateInvoiceAmounts({
  amount,
  pricingMode = PRICING_MODES.VAT_INCLUDED,
  taxTreatment = TAX_TREATMENTS.TAXABLE,
  vatRate = 10,
  invoiceKind = INVOICE_KINDS.FULL,
  previouslyInvoicedAdvance = 0,
  previouslyInvoicedAdvanceBase = null,
  previouslyInvoicedAdvanceVat = null,
  bookingGrossTotal = null
}) {
  const rawCents = eurosToCents(amount);
  if (Number.isNaN(rawCents) || rawCents < 0) {
    return {
      valid: false,
      error: 'El importe debe ser un número válido mayor o igual que 0.',
      taxBase: 0,
      vatRate: 0,
      vatAmount: 0,
      totalAmount: 0,
      previouslyInvoicedAdvance: 0,
      remainingAmount: 0,
      isExempt: false,
      vatLabel: '0,00 €'
    };
  }

  const prevAdvanceCents = eurosToCents(previouslyInvoicedAdvance || 0);
  if (Number.isNaN(prevAdvanceCents) || prevAdvanceCents < 0) {
    return {
      valid: false,
      error: 'El anticipo previamente facturado no puede ser negativo.',
      taxBase: 0,
      vatRate: 0,
      vatAmount: 0,
      totalAmount: 0,
      previouslyInvoicedAdvance: 0,
      remainingAmount: 0,
      isExempt: false,
      vatLabel: '0,00 €'
    };
  }

  let effectiveInputCents = rawCents;
  if (invoiceKind === INVOICE_KINDS.FINAL && prevAdvanceCents > 0) {
    if (prevAdvanceCents > rawCents) {
      return {
        valid: false,
        error: 'El anticipo previamente facturado no puede superar el importe total de la reserva.',
        taxBase: 0,
        vatRate: 0,
        vatAmount: 0,
        totalAmount: 0,
        previouslyInvoicedAdvance: centsToEuros(prevAdvanceCents),
        remainingAmount: 0,
        isExempt: false,
        vatLabel: '0,00 €'
      };
    }
    effectiveInputCents = rawCents - prevAdvanceCents;
  }

  const isExempt = taxTreatment === TAX_TREATMENTS.EXEMPT;
  const isNotSubject = taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
  const effectiveRate =
    isExempt || isNotSubject || taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO
      ? 0
      : Number(vatRate);

  if (!Number.isFinite(effectiveRate) || effectiveRate < 0 || effectiveRate > 100) {
    return {
      valid: false,
      error: 'El tipo de IVA seleccionado no es válido.',
      taxBase: 0,
      vatRate: 0,
      vatAmount: 0,
      totalAmount: 0,
      previouslyInvoicedAdvance: centsToEuros(prevAdvanceCents),
      remainingAmount: 0,
      isExempt,
      isNotSubject,
      vatLabel: isExempt ? 'Exento' : isNotSubject ? 'No sujeta' : '0,00 €'
    };
  }

  let baseCents = 0;
  let vatCents = 0;
  let totalCents = 0;

  // Solo aplicar ajuste por diferencia acumulada (total estancia - anticipos) cuando los anticipos previos
  // compartían el mismo régimen de IVA que la factura final. Si hubo un anticipo exento anterior al 01/12/2026
  // (IVA = 0 sobre importe > 0) y el resto tributa al 10 %, NO se debe repercutir IVA sobre la parte exenta.
  const prevVatCentsRaw =
    previouslyInvoicedAdvanceVat !== null && previouslyInvoicedAdvanceVat !== undefined
      ? eurosToCents(previouslyInvoicedAdvanceVat)
      : null;
  const priorAdvanceWasMixedOrExempt =
    prevAdvanceCents > 0 &&
    ((effectiveRate > 0 && prevVatCentsRaw === 0) ||
      (effectiveRate === 0 && prevVatCentsRaw !== null && prevVatCentsRaw > 0));

  const hasCumulativeAdvBreakdown =
    invoiceKind === INVOICE_KINDS.FINAL &&
    prevAdvanceCents > 0 &&
    !priorAdvanceWasMixedOrExempt &&
    previouslyInvoicedAdvanceBase !== null &&
    previouslyInvoicedAdvanceBase !== undefined &&
    previouslyInvoicedAdvanceVat !== null &&
    previouslyInvoicedAdvanceVat !== undefined;

  if (hasCumulativeAdvBreakdown) {
    // Ajuste exacto al céntimo por diferencia acumulada (total estancia - anticipos netos facturados)
    const prevBaseCents = eurosToCents(previouslyInvoicedAdvanceBase);
    const prevVatCents = eurosToCents(previouslyInvoicedAdvanceVat);
    let fullBaseCents = 0;
    let fullVatCents = 0;
    let fullTotalCents = 0;
    if (effectiveRate === 0) {
      fullBaseCents = rawCents;
      fullVatCents = 0;
      fullTotalCents = rawCents;
    } else if (pricingMode === PRICING_MODES.VAT_INCLUDED) {
      fullTotalCents = rawCents;
      fullBaseCents = roundCents(fullTotalCents / (1 + effectiveRate / 100));
      fullVatCents = fullTotalCents - fullBaseCents;
    } else {
      fullBaseCents = rawCents;
      fullVatCents = roundCents((fullBaseCents * effectiveRate) / 100);
      fullTotalCents = fullBaseCents + fullVatCents;
    }
    totalCents = fullTotalCents - prevAdvanceCents;
    baseCents = fullBaseCents - prevBaseCents;
    vatCents = fullVatCents - prevVatCents;
    // Garantizar coherencia estricta base + IVA === total
    if (baseCents + vatCents !== totalCents) {
      vatCents = totalCents - baseCents;
    }
  } else if (effectiveRate === 0) {
    baseCents = effectiveInputCents;
    vatCents = 0;
    totalCents = effectiveInputCents;
  } else if (pricingMode === PRICING_MODES.VAT_INCLUDED) {
    totalCents = effectiveInputCents;
    baseCents = roundCents(totalCents / (1 + effectiveRate / 100));
    vatCents = totalCents - baseCents;
  } else {
    baseCents = effectiveInputCents;
    vatCents = roundCents((baseCents * effectiveRate) / 100);
    totalCents = baseCents + vatCents;
  }

  let remainingCents = 0;
  if (bookingGrossTotal !== null && bookingGrossTotal !== undefined && bookingGrossTotal !== '') {
    const bookingCents = eurosToCents(bookingGrossTotal);
    if (!Number.isNaN(bookingCents) && bookingCents >= 0) {
      const alreadyCovered =
        invoiceKind === INVOICE_KINDS.FINAL
          ? prevAdvanceCents + totalCents
          : invoiceKind === INVOICE_KINDS.ADVANCE
            ? prevAdvanceCents + totalCents
            : totalCents;
      remainingCents = Math.max(0, bookingCents - alreadyCovered);
    }
  }

  const taxBase = centsToEuros(baseCents);
  const vatAmount = centsToEuros(vatCents);
  const totalAmount = centsToEuros(totalCents);

  return {
    valid: true,
    error: null,
    taxBase,
    vatRate: effectiveRate,
    vatAmount,
    totalAmount,
    previouslyInvoicedAdvance: centsToEuros(prevAdvanceCents),
    remainingAmount: centsToEuros(remainingCents),
    isExempt,
    isNotSubject,
    taxTreatment,
    pricingMode,
    vatLabel: isExempt ? 'Exento' : isNotSubject ? 'No sujeta' : formatCurrencyES(vatAmount)
  };
}

/**
 * Calcula comisión estimada, porcentaje e ingreso neto informativos de una reserva de plataforma
 * (Booking / Airbnb), separando claramente el bruto del alojamiento, la comisión y la liquidación neta.
 */
export function getBookingEconomicSummary(booking) {
  const grossCents = eurosToCents(booking?.totalAmount || 0);
  const netCents = eurosToCents(booking?.netIncome ?? booking?.totalAmount ?? 0);
  const depositCents = eurosToCents(booking?.deposit || 0);
  const safeGrossCents = Number.isNaN(grossCents) ? 0 : grossCents;
  const safeNetCents = Number.isNaN(netCents) ? 0 : netCents;
  const commissionCents = Math.max(0, safeGrossCents - safeNetCents);
  const channelId = String(booking?.channelId || '').toLowerCase();
  const isPlatformChannel = channelId === 'booking' || channelId === 'airbnb';
  const commissionRatePct =
    safeGrossCents > 0 ? Number(((commissionCents / safeGrossCents) * 100).toFixed(2)) : 0;

  const payments = Array.isArray(booking?.payments) ? booking.payments : [];
  let platformPayoutCents = 0;
  let latestPlatformPayoutDate = null;
  let latestCustomerPaymentDate = null;

  for (const p of payments) {
    if (p.isReversed) continue;
    const pCents = Number(p.amountCents ?? eurosToCents(p.amount || 0)) || 0;
    if (p.paymentScope === 'platform_net_payout') {
      platformPayoutCents += pCents;
      if (p.movementType === 'payment' && p.paymentDate) {
        if (!latestPlatformPayoutDate || p.paymentDate > latestPlatformPayoutDate) {
          latestPlatformPayoutDate = p.paymentDate;
        }
      }
    } else if (p.paymentScope === 'gross_customer' && p.movementType === 'payment' && p.paymentDate) {
      if (!latestCustomerPaymentDate || p.paymentDate > latestCustomerPaymentDate) {
        latestCustomerPaymentDate = p.paymentDate;
      }
    }
  }

  return {
    isPlatformChannel,
    grossAmount: centsToEuros(safeGrossCents),
    channelCommission: centsToEuros(commissionCents),
    commissionRatePct,
    netIncome: centsToEuros(safeNetCents),
    deposit: centsToEuros(Number.isNaN(depositCents) ? 0 : depositCents),
    platformPayoutRecorded: centsToEuros(Math.max(0, platformPayoutCents)),
    platformPayoutDate: latestPlatformPayoutDate,
    customerPaymentDate: latestCustomerPaymentDate
  };
}

/**
 * Calcula el estado de facturación de una reserva exclusivamente a partir de facturas confirmadas (simuladas),
 * evitando contabilizar borradores.
 */
export function getBookingInvoicingState(booking, issuedInvoices = []) {
  const totalCents = eurosToCents(booking?.totalAmount || 0);
  const depositCents = eurosToCents(booking?.deposit || 0);

  let invoicedCents = 0;
  let advanceInvoicedCents = 0;
  let advanceInvoicedBaseCents = 0;
  let advanceInvoicedVatCents = 0;
  let hasFullOrFinal = false;

  const advanceIds = new Set();
  for (const inv of issuedInvoices) {
    if (inv.status === 'draft') continue;
    if (inv.bookingId !== booking?.id) continue;
    if (inv.invoiceKind === INVOICE_KINDS.ADVANCE) {
      advanceIds.add(inv.id);
    }
  }

  for (const inv of issuedInvoices) {
    if (inv.status === 'draft') continue;
    if (inv.bookingId !== booking?.id) continue;

    if (inv.invoiceKind === INVOICE_KINDS.RECTIFYING) {
      // Las rectificaciones sobre anticipos SÍ ajustan el anticipo neto facturado;
      // las rectificaciones sobre facturas íntegras/finales NO reabren la reserva como pendiente.
      if (inv.rectifiedDocumentId && advanceIds.has(inv.rectifiedDocumentId)) {
        const rTotal = eurosToCents(inv.totalAmount || 0);
        const rBase = eurosToCents(inv.taxBase || 0);
        const rVat = eurosToCents(inv.vatAmount || 0);
        if (!Number.isNaN(rTotal)) {
          invoicedCents += rTotal;
          advanceInvoicedCents += rTotal;
        }
        if (!Number.isNaN(rBase)) advanceInvoicedBaseCents += rBase;
        if (!Number.isNaN(rVat)) advanceInvoicedVatCents += rVat;
      }
      continue;
    }

    const invTotal = eurosToCents(inv.totalAmount || 0);
    if (!Number.isNaN(invTotal) && invTotal > 0) {
      invoicedCents += invTotal;
      if (inv.invoiceKind === INVOICE_KINDS.FULL || inv.invoiceKind === INVOICE_KINDS.FINAL) {
        hasFullOrFinal = true;
      }
      if (inv.invoiceKind === INVOICE_KINDS.ADVANCE) {
        advanceInvoicedCents += invTotal;
        const advB = eurosToCents(inv.taxBase || 0);
        const advV = eurosToCents(inv.vatAmount || 0);
        if (!Number.isNaN(advB)) advanceInvoicedBaseCents += advB;
        if (!Number.isNaN(advV)) advanceInvoicedVatCents += advV;
      }
    }
  }

  const safeTotalCents = Number.isNaN(totalCents) ? 0 : totalCents;
  const safeInvoicedCents = Math.max(0, invoicedCents);
  const safeAdvCents = Math.max(0, advanceInvoicedCents);
  const pendingCents = hasFullOrFinal ? 0 : Math.max(0, safeTotalCents - safeInvoicedCents);
  const fullyInvoicedByAdvances =
    !hasFullOrFinal && safeTotalCents > 0 && safeAdvCents >= safeTotalCents;

  let billingStatus = 'pending';
  if (hasFullOrFinal || (safeTotalCents > 0 && pendingCents === 0)) {
    billingStatus = 'invoiced';
  } else if (safeInvoicedCents > 0 && pendingCents > 0) {
    billingStatus = 'partial';
  }

  return {
    totalAmount: centsToEuros(safeTotalCents),
    invoicedAmount: centsToEuros(safeInvoicedCents),
    pendingAmount: centsToEuros(pendingCents),
    depositCollected: centsToEuros(Number.isNaN(depositCents) ? 0 : depositCents),
    advanceInvoiced: centsToEuros(safeAdvCents),
    advanceInvoicedBase: centsToEuros(Math.max(0, advanceInvoicedBaseCents)),
    advanceInvoicedVat: centsToEuros(Math.max(0, advanceInvoicedVatCents)),
    fullyInvoicedByAdvances,
    billingStatus
  };
}

/**
 * Evalúa si un borrador tiene todos los datos obligatorios para confirmación simulada.
 */
export function evaluateDraftCompleteness(draft) {
  const missingFields = [];
  const isSimplified = draft?.invoiceFormat === INVOICE_FORMATS.SIMPLIFIED;
  if (!isSimplified && !draft?.customer?.name?.trim()) {
    missingFields.push('Nombre / Razón social');
  }
  if (draft?.invoiceFormat === INVOICE_FORMATS.COMPLETE) {
    if (!draft?.customer?.taxId?.trim()) {
      missingFields.push('NIF / NIE / CIF');
    }
    if (!draft?.customer?.address?.trim()) {
      missingFields.push('Domicilio');
    }
  }
  if (draft?.invoiceKind === INVOICE_KINDS.RECTIFYING) {
    if (!draft?.rectificationReason?.trim() || draft.rectificationReason.trim().length < 5) {
      missingFields.push('Motivo de rectificación');
    }
  }
  if (
    draft?.taxTreatment === TAX_TREATMENTS.EXEMPT ||
    draft?.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
  ) {
    if (!draft?.exemptionReason?.trim() || draft.exemptionReason.trim().length < 8) {
      missingFields.push(
        draft.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
          ? 'Referencia normativa de no sujeción'
          : 'Referencia normativa de exención'
      );
    }
  }
  return {
    isComplete: missingFields.length === 0,
    missingFields
  };
}

/**
 * Calcula los importes fiscales exactos en céntimos para una factura rectificativa
 * (por diferencias o por sustitución) evitando duplicidades de efecto económico.
 * Devuelve siempre en taxBase / vatAmount / totalAmount el efecto neto firmado (delta).
 */
export function calculateRectificationAmounts({
  rectificationType = RECTIFICATION_TYPES.PARTIAL_REDUCTION,
  rectificationMode = RECTIFICATION_MODES.DIFFERENCES,
  amount = 0,
  pricingMode = PRICING_MODES.VAT_INCLUDED,
  taxTreatment = TAX_TREATMENTS.TAXABLE,
  vatRate = 10,
  currentEffectiveBase = 0,
  currentEffectiveVat = 0,
  currentEffectiveTotal = 0
}) {
  const curBaseCents = eurosToCents(currentEffectiveBase || 0);
  const curVatCents = eurosToCents(currentEffectiveVat || 0);
  const curTotalCents = eurosToCents(currentEffectiveTotal || 0);
  const isExempt = taxTreatment === TAX_TREATMENTS.EXEMPT;
  const isNotSubject = taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
  const effVatRate =
    isExempt || isNotSubject || taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO
      ? 0
      : Number(vatRate) || 0;

  const splitPositive = (positiveCents) => {
    if (positiveCents === 0) return { baseCents: 0, vatCents: 0, totalCents: 0 };
    if (effVatRate === 0) return { baseCents: positiveCents, vatCents: 0, totalCents: positiveCents };
    if (pricingMode === PRICING_MODES.VAT_EXCLUDED) {
      const baseCents = positiveCents;
      const vatCents = roundCents((baseCents * effVatRate) / 100);
      return { baseCents, vatCents, totalCents: baseCents + vatCents };
    }
    const totalCents = positiveCents;
    const baseCents = roundCents(totalCents / (1 + effVatRate / 100));
    const vatCents = totalCents - baseCents;
    return { baseCents, vatCents, totalCents };
  };

  let deltaBaseCents = 0;
  let deltaVatCents = 0;
  let deltaTotalCents = 0;

  if (rectificationType === RECTIFICATION_TYPES.FISCAL_DATA) {
    deltaBaseCents = 0;
    deltaVatCents = 0;
    deltaTotalCents = 0;
  } else if (rectificationType === RECTIFICATION_TYPES.TOTAL_REVERSAL) {
    if (curTotalCents <= 0) {
      return {
        valid: false,
        error: 'El saldo rectificable de la factura original ya es 0,00 €.',
        taxBase: 0,
        vatRate: effVatRate,
        vatAmount: 0,
        totalAmount: 0,
        isExempt,
        vatLabel: isExempt ? 'Exento' : '0,00 €'
      };
    }
    deltaBaseCents = -curBaseCents;
    deltaVatCents = -curVatCents;
    deltaTotalCents = -curTotalCents;
  } else if (rectificationType === RECTIFICATION_TYPES.VAT_CORRECTION) {
    const rawTarget = eurosToCents(amount === '' || amount === null || amount === undefined ? centsToEuros(curTotalCents) : amount);
    if (Number.isNaN(rawTarget) || rawTarget < 0) {
      return { valid: false, error: 'El importe objetivo debe ser mayor o igual que 0.', taxBase: 0, vatRate: effVatRate, vatAmount: 0, totalAmount: 0, isExempt, vatLabel: '0,00 €' };
    }
    const target = splitPositive(rawTarget);
    deltaBaseCents = target.baseCents - curBaseCents;
    deltaVatCents = target.vatCents - curVatCents;
    deltaTotalCents = target.totalCents - curTotalCents;
  } else if (rectificationMode === RECTIFICATION_MODES.SUBSTITUTION) {
    if (amount === '' || amount === null || amount === undefined) {
      return {
        valid: false,
        error: 'Introduce el nuevo importe sustituido de la factura.',
        taxBase: 0,
        vatRate: effVatRate,
        vatAmount: 0,
        totalAmount: 0,
        isExempt,
        vatLabel: isExempt ? 'Exento' : '0,00 €'
      };
    }
    const rawReplacement = eurosToCents(amount);
    if (Number.isNaN(rawReplacement) || rawReplacement < 0) {
      return { valid: false, error: 'El nuevo importe sustituido debe ser mayor o igual que 0.', taxBase: 0, vatRate: effVatRate, vatAmount: 0, totalAmount: 0, isExempt, vatLabel: '0,00 €' };
    }
    const target = splitPositive(rawReplacement);
    deltaBaseCents = target.baseCents - curBaseCents;
    deltaVatCents = target.vatCents - curVatCents;
    deltaTotalCents = target.totalCents - curTotalCents;
  } else {
    if (amount === '' || amount === null || amount === undefined) {
      return {
        valid: false,
        error: 'Introduce un importe válido mayor que 0.',
        taxBase: 0,
        vatRate: effVatRate,
        vatAmount: 0,
        totalAmount: 0,
        isExempt,
        vatLabel: isExempt ? 'Exento' : '0,00 €'
      };
    }
    const rawDelta = eurosToCents(amount);
    if (Number.isNaN(rawDelta) || rawDelta <= 0) {
      return {
        valid: false,
        error: 'Introduce un importe positivo mayor que 0 para calcular la diferencia.',
        taxBase: 0,
        vatRate: effVatRate,
        vatAmount: 0,
        totalAmount: 0,
        isExempt,
        vatLabel: isExempt ? 'Exento' : '0,00 €'
      };
    }
    const split = splitPositive(rawDelta);
    if (rectificationType === RECTIFICATION_TYPES.PARTIAL_REDUCTION) {
      if (split.totalCents > curTotalCents) {
        return {
          valid: false,
          error: `La reducción (${formatCurrencyES(centsToEuros(split.totalCents))}) supera el saldo rectificable disponible (${formatCurrencyES(centsToEuros(curTotalCents))}).`,
          taxBase: 0,
          vatRate: effVatRate,
          vatAmount: 0,
          totalAmount: 0,
          isExempt,
          vatLabel: isExempt ? 'Exento' : '0,00 €'
        };
      }
      deltaBaseCents = -split.baseCents;
      deltaVatCents = -split.vatCents;
      deltaTotalCents = -split.totalCents;
    } else {
      deltaBaseCents = split.baseCents;
      deltaVatCents = split.vatCents;
      deltaTotalCents = split.totalCents;
    }
  }

  if (curTotalCents + deltaTotalCents < 0) {
    return {
      valid: false,
      error: `La rectificación excede el saldo rectificable disponible (${formatCurrencyES(centsToEuros(curTotalCents))}).`,
      taxBase: 0,
      vatRate: effVatRate,
      vatAmount: 0,
      totalAmount: 0,
      isExempt,
      vatLabel: isExempt ? 'Exento' : '0,00 €'
    };
  }

  const replacementBaseCents = curBaseCents + deltaBaseCents;
  const replacementVatCents = curVatCents + deltaVatCents;
  const replacementTotalCents = curTotalCents + deltaTotalCents;

  return {
    valid: true,
    error: null,
    taxBase: centsToEuros(deltaBaseCents),
    vatRate: effVatRate,
    vatAmount: centsToEuros(deltaVatCents),
    totalAmount: centsToEuros(deltaTotalCents),
    previouslyInvoicedAdvance: 0,
    remainingAmount: centsToEuros(replacementTotalCents),
    replacementBase: centsToEuros(replacementBaseCents),
    replacementVat: centsToEuros(replacementVatCents),
    replacementTotal: centsToEuros(replacementTotalCents),
    isExempt,
    isNotSubject,
    vatLabel: isExempt
      ? 'Exento'
      : isNotSubject
        ? 'No sujeta'
        : formatCurrencyES(centsToEuros(deltaVatCents))
  };
}

/**
 * Calcula el resumen fiscal agregado y desglosado por alojamiento, tipo de IVA,
 * naturaleza, canal de reserva y mes únicamente a partir de facturas confirmadas (excluyendo borradores).
 * Todos los cálculos se realizan en céntimos enteros.
 */
export function computeFiscalSummary(
  issuedInvoices = [],
  {
    houseId = 'all',
    channelId = 'all',
    year = 'all',
    quarter = 'all',
    dateBasis = 'issueDate'
  } = {}
) {
  const effectiveDateBasis =
    dateBasis === 'accrualDate'
      ? 'accrualDate'
      : dateBasis === 'operationDate'
        ? 'operationDate'
        : 'issueDate';

  const getImputationDate = (inv) =>
    effectiveDateBasis === 'accrualDate'
      ? inv.accrualDate || inv.operationDate || inv.issueDate || ''
      : effectiveDateBasis === 'operationDate'
        ? inv.operationDate || inv.issueDate || ''
        : inv.issueDate || inv.operationDate || '';

  const filtered = issuedInvoices.filter((inv) => {
    if (inv.status === 'draft') return false;
    if (houseId !== 'all' && inv.houseId !== houseId) return false;
    if (channelId !== 'all' && (inv.channelId || 'web') !== channelId) return false;
    const dateStr = getImputationDate(inv);
    const invYear = dateStr.slice(0, 4);
    const invMonth = Number(dateStr.slice(5, 7));
    if (year !== 'all' && invYear !== String(year)) return false;
    if (quarter !== 'all') {
      const q = Math.ceil(invMonth / 3);
      if (`Q${q}` !== quarter) return false;
    }
    return true;
  });

  let taxBaseCents = 0;
  let taxableBaseCents = 0;
  let vatCents = 0;
  let totalCents = 0;
  let exemptCents = 0;
  let positiveTotalCents = 0;
  let rectificationsTotalCents = 0;

  const houseBuckets = {
    gredos: { documentsCount: 0, taxableBaseCents: 0, vatCents: 0, exemptCents: 0, totalCents: 0 },
    valles: { documentsCount: 0, taxableBaseCents: 0, vatCents: 0, exemptCents: 0, totalCents: 0 }
  };

  const treatmentBuckets = {
    rate10: { label: 'Gravada — IVA 10 %', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    rate21: { label: 'Gravada — IVA 21 %', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    rate0: { label: 'Gravada — Tipo 0 %', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    exempt: { label: 'Operaciones exentas de IVA', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    notSubject: { label: 'Operaciones no sujetas a IVA', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 }
  };

  const kindBuckets = {
    full: { label: 'Íntegra', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    advance: { label: 'Anticipo', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    final: { label: 'Final', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    rectifying: { label: 'Rectificativa', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 }
  };

  const channelBuckets = {
    web: { label: 'Web', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    booking: { label: 'Booking', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    airbnb: { label: 'Airbnb', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 },
    direct: { label: 'Directa', documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 }
  };

  const monthMap = new Map();

  for (const inv of filtered) {
    const baseC = eurosToCents(inv.taxBase || 0);
    const vatC = eurosToCents(inv.vatAmount || 0);
    const totalC = eurosToCents(inv.totalAmount || 0);
    const safeBase = Number.isNaN(baseC) ? 0 : baseC;
    const safeVat = Number.isNaN(vatC) ? 0 : vatC;
    const safeTotal = Number.isNaN(totalC) ? 0 : totalC;
    const isExempt = inv.taxTreatment === TAX_TREATMENTS.EXEMPT;
    const isNotSubject = inv.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
    const isRect = inv.invoiceKind === INVOICE_KINDS.RECTIFYING;
    const hasMixedLines =
      Array.isArray(inv.taxBreakdown) && inv.taxBreakdown.length > 1;

    taxBaseCents += safeBase;
    vatCents += safeVat;
    totalCents += safeTotal;

    if (isRect) {
      rectificationsTotalCents += safeTotal;
    } else {
      positiveTotalCents += safeTotal;
    }

    if (hasMixedLines) {
      const seenKeys = new Set();
      for (const tbItem of inv.taxBreakdown) {
        const bC = eurosToCents(tbItem.taxBase || 0) || 0;
        const vC = eurosToCents(tbItem.vatAmount || 0) || 0;
        const tC = eurosToCents(tbItem.totalAmount || 0) || 0;
        const itemExempt = tbItem.taxTreatment === TAX_TREATMENTS.EXEMPT;
        const itemNotSubject = tbItem.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
        if (itemExempt || itemNotSubject) {
          exemptCents += bC;
        } else {
          taxableBaseCents += bC;
        }
        if (houseBuckets[inv.houseId]) {
          if (itemExempt || itemNotSubject) {
            houseBuckets[inv.houseId].exemptCents += bC;
          } else {
            houseBuckets[inv.houseId].taxableBaseCents += bC;
          }
        }
        let tKey = 'rate10';
        if (itemExempt) tKey = 'exempt';
        else if (itemNotSubject) tKey = 'notSubject';
        else if (tbItem.taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO || Number(tbItem.vatRate) === 0) tKey = 'rate0';
        else if (Number(tbItem.vatRate) === 21) tKey = 'rate21';
        const tb = treatmentBuckets[tKey];
        if (!seenKeys.has(tKey)) {
          tb.documentsCount += 1;
          seenKeys.add(tKey);
        }
        tb.baseCents += bC;
        tb.vatCents += vC;
        tb.totalCents += tC;
      }
      if (houseBuckets[inv.houseId]) {
        houseBuckets[inv.houseId].documentsCount += 1;
        houseBuckets[inv.houseId].vatCents += safeVat;
        houseBuckets[inv.houseId].totalCents += safeTotal;
      }
    } else {
      if (isExempt || isNotSubject) {
        exemptCents += safeBase;
      } else {
        taxableBaseCents += safeBase;
      }

      if (houseBuckets[inv.houseId]) {
        const hb = houseBuckets[inv.houseId];
        hb.documentsCount += 1;
        hb.vatCents += safeVat;
        hb.totalCents += safeTotal;
        if (isExempt || isNotSubject) {
          hb.exemptCents += safeBase;
        } else {
          hb.taxableBaseCents += safeBase;
        }
      }

      let tKey = 'rate10';
      if (isExempt) {
        tKey = 'exempt';
      } else if (isNotSubject) {
        tKey = 'notSubject';
      } else if (inv.taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO || Number(inv.vatRate) === 0) {
        tKey = 'rate0';
      } else if (Number(inv.vatRate) === 21) {
        tKey = 'rate21';
      }
      const tb = treatmentBuckets[tKey];
      tb.documentsCount += 1;
      tb.baseCents += safeBase;
      tb.vatCents += safeVat;
      tb.totalCents += safeTotal;
    }

    const kKey = kindBuckets[inv.invoiceKind] ? inv.invoiceKind : 'full';
    const kb = kindBuckets[kKey];
    kb.documentsCount += 1;
    kb.baseCents += safeBase;
    kb.vatCents += safeVat;
    kb.totalCents += safeTotal;

    const chKey = inv.channelId || 'web';
    if (!channelBuckets[chKey]) {
      channelBuckets[chKey] = { label: chKey, documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 };
    }
    const cb = channelBuckets[chKey];
    cb.documentsCount += 1;
    cb.baseCents += safeBase;
    cb.vatCents += safeVat;
    cb.totalCents += safeTotal;

    const ym = getImputationDate(inv).slice(0, 7) || 'Sin fecha';
    const mb = monthMap.get(ym) || { monthKey: ym, documentsCount: 0, baseCents: 0, vatCents: 0, totalCents: 0 };
    mb.documentsCount += 1;
    mb.baseCents += safeBase;
    mb.vatCents += safeVat;
    mb.totalCents += safeTotal;
    monthMap.set(ym, mb);
  }

  const byHouse = {};
  for (const [k, hb] of Object.entries(houseBuckets)) {
    byHouse[k] = {
      documentsCount: hb.documentsCount,
      taxableBase: centsToEuros(hb.taxableBaseCents),
      vatAmount: centsToEuros(hb.vatCents),
      exemptAmount: centsToEuros(hb.exemptCents),
      totalAmount: centsToEuros(hb.totalCents)
    };
  }

  const mapBucketGroup = (buckets) => {
    const out = {};
    for (const [k, b] of Object.entries(buckets)) {
      out[k] = {
        label: b.label,
        documentsCount: b.documentsCount,
        baseAmount: centsToEuros(b.baseCents),
        vatAmount: centsToEuros(b.vatCents),
        totalAmount: centsToEuros(b.totalCents)
      };
    }
    return out;
  };

  const byMonth = [...monthMap.values()]
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
    .map((m) => ({
      monthKey: m.monthKey,
      documentsCount: m.documentsCount,
      baseAmount: centsToEuros(m.baseCents),
      vatAmount: centsToEuros(m.vatCents),
      totalAmount: centsToEuros(m.totalCents)
    }));

  return {
    imputationDateField: effectiveDateBasis,
    documentsCount: filtered.length,
    taxBase: centsToEuros(taxBaseCents),
    taxableBase: centsToEuros(taxableBaseCents),
    vatAmount: centsToEuros(vatCents),
    positiveTotal: centsToEuros(positiveTotalCents),
    rectificationsTotal: centsToEuros(rectificationsTotalCents),
    totalAmount: centsToEuros(totalCents),
    exemptAmount: centsToEuros(exemptCents),
    byHouse,
    byTaxTreatment: mapBucketGroup(treatmentBuckets),
    byKind: mapBucketGroup(kindBuckets),
    byChannel: mapBucketGroup(channelBuckets),
    byMonth,
    filteredInvoices: filtered
  };
}
