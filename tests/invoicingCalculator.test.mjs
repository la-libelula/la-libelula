import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRICING_MODES,
  TAX_TREATMENTS,
  INVOICE_KINDS,
  INVOICE_FORMATS,
  formatCurrencyES,
  formatDateES,
  buildDefaultInvoiceConcept,
  calculateInvoiceAmounts,
  calculateMixedInvoiceLines,
  determineAutomaticTaxTreatment,
  resolveDefaultInvoiceFormat,
  DEFAULT_SIMPLIFIED_LIMIT_EUR,
  getBookingEconomicSummary,
  getBookingInvoicingState,
  evaluateDraftCompleteness,
  computeFiscalSummary
} from '../src/utils/invoicingCalculator.js';
import { MOCK_INITIAL_ISSUED, MOCK_PENDING_BOOKINGS } from '../src/data/invoicingMockData.js';

test('Tabla F1.5: 510 € IVA incluido 10 % -> Base 463.64, IVA 46.36, Total 510.00', () => {
  const r = calculateInvoiceAmounts({
    amount: 510,
    pricingMode: PRICING_MODES.VAT_INCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 463.64);
  assert.equal(r.vatAmount, 46.36);
  assert.equal(r.totalAmount, 510.0);
  assert.equal(Number((r.taxBase + r.vatAmount).toFixed(2)), r.totalAmount);
});

test('Tabla F1.5: 550 € IVA incluido 10 % -> Base 500.00, IVA 50.00, Total 550.00', () => {
  const r = calculateInvoiceAmounts({
    amount: 550,
    pricingMode: PRICING_MODES.VAT_INCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 500.0);
  assert.equal(r.vatAmount, 50.0);
  assert.equal(r.totalAmount, 550.0);
});

test('Tabla F1.5: 500 € más IVA 10 % -> Base 500.00, IVA 50.00, Total 550.00', () => {
  const r = calculateInvoiceAmounts({
    amount: 500,
    pricingMode: PRICING_MODES.VAT_EXCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 500.0);
  assert.equal(r.vatAmount, 50.0);
  assert.equal(r.totalAmount, 550.0);
});

test('Tabla F1.5: 500 € más IVA 21 % -> Base 500.00, IVA 105.00, Total 605.00', () => {
  const r = calculateInvoiceAmounts({
    amount: 500,
    pricingMode: PRICING_MODES.VAT_EXCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 21
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 500.0);
  assert.equal(r.vatAmount, 105.0);
  assert.equal(r.totalAmount, 605.0);
});

test('Tabla F1.5: 500 € al 0 % -> Base 500.00, IVA 0.00, Total 500.00 (no exenta)', () => {
  const r = calculateInvoiceAmounts({
    amount: 500,
    pricingMode: PRICING_MODES.VAT_EXCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE_ZERO,
    vatRate: 0
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 500.0);
  assert.equal(r.vatAmount, 0.0);
  assert.equal(r.totalAmount, 500.0);
  assert.equal(r.isExempt, false);
  assert.equal(r.vatLabel, '0,00 €');
});

test('Tabla F1.5: 500 € exentos -> Base 500.00, IVA Exento, Total 500.00', () => {
  const r = calculateInvoiceAmounts({
    amount: 500,
    pricingMode: PRICING_MODES.VAT_EXCLUDED,
    taxTreatment: TAX_TREATMENTS.EXEMPT,
    vatRate: 0
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 500.0);
  assert.equal(r.vatAmount, 0.0);
  assert.equal(r.totalAmount, 500.0);
  assert.equal(r.isExempt, true);
  assert.equal(r.vatLabel, 'Exento');
});

test('Importes con decimales: coherencia exacta al céntimo (base + cuota === total)', () => {
  const r = calculateInvoiceAmounts({
    amount: '333,33',
    pricingMode: PRICING_MODES.VAT_INCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10
  });
  assert.equal(r.valid, true);
  assert.equal(r.taxBase, 303.03);
  assert.equal(r.vatAmount, 30.3);
  assert.equal(r.totalAmount, 333.33);
  assert.equal(Number((r.taxBase + r.vatAmount).toFixed(2)), r.totalAmount);
});

test('Valores inválidos y negativos son rechazados', () => {
  assert.equal(calculateInvoiceAmounts({ amount: -100 }).valid, false);
  assert.equal(calculateInvoiceAmounts({ amount: 'abc' }).valid, false);
  assert.equal(calculateInvoiceAmounts({ amount: 500, previouslyInvoicedAdvance: -20 }).valid, false);
  assert.equal(
    calculateInvoiceAmounts({
      amount: 500,
      invoiceKind: INVOICE_KINDS.FINAL,
      previouslyInvoicedAdvance: 600
    }).valid,
    false
  );
});

test('Factura final descuenta anticipo previamente facturado sin duplicar importes', () => {
  const r = calculateInvoiceAmounts({
    amount: 780,
    pricingMode: PRICING_MODES.VAT_INCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10,
    invoiceKind: INVOICE_KINDS.FINAL,
    previouslyInvoicedAdvance: 200,
    bookingGrossTotal: 780
  });
  assert.equal(r.valid, true);
  assert.equal(r.totalAmount, 580.0);
  assert.equal(r.taxBase, 527.27);
  assert.equal(r.vatAmount, 52.73);
  assert.equal(r.previouslyInvoicedAdvance, 200.0);
  assert.equal(r.remainingAmount, 0.0);
});

test('Comisiones de plataformas: separa bruto, comisión y neto sin usar neto como base automática', () => {
  const summary = getBookingEconomicSummary({
    totalAmount: 510,
    netIncome: 433.5,
    deposit: 0
  });
  assert.equal(summary.grossAmount, 510.0);
  assert.equal(summary.channelCommission, 76.5);
  assert.equal(summary.netIncome, 433.5);
});

test('Resumen fiscal excluye borradores y separa operaciones exentas', () => {
  const summary = computeFiscalSummary(
    [
      { status: 'draft', houseId: 'gredos', issueDate: '2026-02-01', taxBase: 999, vatAmount: 99.9, totalAmount: 1098.9, taxTreatment: TAX_TREATMENTS.TAXABLE },
      { status: 'simulated_issued', houseId: 'gredos', issueDate: '2026-02-15', taxBase: 500, vatAmount: 50, totalAmount: 550, taxTreatment: TAX_TREATMENTS.TAXABLE },
      { status: 'simulated_issued', houseId: 'gredos', issueDate: '2026-03-10', taxBase: 500, vatAmount: 0, totalAmount: 500, taxTreatment: TAX_TREATMENTS.EXEMPT }
    ],
    { houseId: 'gredos', year: '2026', quarter: 'Q1' }
  );
  assert.equal(summary.documentsCount, 2);
  assert.equal(summary.taxBase, 1000.0);
  assert.equal(summary.vatAmount, 50.0);
  assert.equal(summary.totalAmount, 1050.0);
  assert.equal(summary.exemptAmount, 500.0);
});

test('F1-MEJ-008: Formatos españoles de moneda (miles) y fechas DD/MM/AAAA', () => {
  assert.equal(formatCurrencyES(1250), '1.250,00 €');
  assert.equal(formatCurrencyES(1760), '1.760,00 €');
  assert.equal(formatCurrencyES(68.18), '68,18 €');
  assert.equal(formatDateES('2026-05-01'), '01/05/2026');
  assert.equal(formatDateES('2026-05-03T14:30:00.000Z'), '03/05/2026');
});

test('F1-MEJ-007: Resumen fiscal ampliado con los 3 documentos iniciales (Gredos y Valles + tratamientos)', () => {
  const s = computeFiscalSummary(MOCK_INITIAL_ISSUED, { houseId: 'all', year: '2026', quarter: 'all' });
  assert.equal(s.documentsCount, 3);
  assert.equal(s.taxableBase, 681.82);
  assert.equal(s.vatAmount, 68.18);
  assert.equal(s.exemptAmount, 500.0);
  assert.equal(s.totalAmount, 1250.0);

  assert.equal(s.byHouse.gredos.documentsCount, 2);
  assert.equal(s.byHouse.gredos.totalAmount, 700.0);
  assert.equal(s.byHouse.gredos.vatAmount, 18.18);

  assert.equal(s.byHouse.valles.documentsCount, 1);
  assert.equal(s.byHouse.valles.totalAmount, 550.0);
  assert.equal(s.byHouse.valles.vatAmount, 50.0);

  assert.equal(s.byTaxTreatment.rate10.documentsCount, 2);
  assert.equal(s.byTaxTreatment.rate10.baseAmount, 681.82);
  assert.equal(s.byTaxTreatment.rate10.vatAmount, 68.18);
  assert.equal(s.byTaxTreatment.rate0.documentsCount, 0);
  assert.equal(s.byTaxTreatment.exempt.documentsCount, 1);
  assert.equal(s.byTaxTreatment.exempt.baseAmount, 500.0);
});

test('F1-MEJ-001 & F1-MEJ-006: Estado de facturación por reserva excluye borradores y detecta parciales', () => {
  const elena = MOCK_PENDING_BOOKINGS.find((b) => b.id === 'mock-res-003');
  const carlos = MOCK_PENDING_BOOKINGS.find((b) => b.id === 'mock-res-002');
  const withDrafts = [
    ...MOCK_INITIAL_ISSUED,
    { id: 'd1', status: 'draft', bookingId: 'mock-res-002', totalAmount: 510 }
  ];

  const elenaState = getBookingInvoicingState(elena, withDrafts);
  assert.equal(elenaState.billingStatus, 'partial');
  assert.equal(elenaState.invoicedAmount, 200.0);
  assert.equal(elenaState.pendingAmount, 580.0);
  assert.equal(elenaState.depositCollected, 200.0);
  assert.equal(elenaState.advanceInvoiced, 200.0);

  const carlosState = getBookingInvoicingState(carlos, withDrafts);
  assert.equal(carlosState.billingStatus, 'pending');
  assert.equal(carlosState.invoicedAmount, 0.0);
  assert.equal(carlosState.pendingAmount, 510.0);
});

test('F1-MEJ-006: Validación de completitud de borradores', () => {
  const incomplete = evaluateDraftCompleteness({
    invoiceFormat: INVOICE_FORMATS.COMPLETE,
    customer: { name: 'Carlos Navarro DEMO', taxId: '', address: '' }
  });
  assert.equal(incomplete.isComplete, false);
  assert.deepEqual(incomplete.missingFields, ['NIF / NIE / CIF', 'Domicilio']);

  const complete = evaluateDraftCompleteness({
    invoiceFormat: INVOICE_FORMATS.COMPLETE,
    customer: { name: 'Carlos Navarro DEMO', taxId: '99999999R', address: 'Calle Prueba 1' }
  });
  assert.equal(complete.isComplete, true);
  assert.equal(complete.missingFields.length, 0);
});

test('F1-MEJ-002: Concepto autogenerado con formato español', () => {
  const c = buildDefaultInvoiceConcept({
    houseName: 'La Libélula de Valles',
    checkIn: '2026-05-01',
    checkOut: '2026-05-03',
    nights: 2,
    invoiceKind: INVOICE_KINDS.FULL
  });
  assert.equal(
    c,
    'Alojamiento rural de alquiler íntegro en La Libélula de Valles, del 01/05/2026 al 03/05/2026 (2 noches).'
  );
});

test('F6.3.2: Límite de factura simplificada 3.000 € y selección predeterminada automática', () => {
  assert.equal(DEFAULT_SIMPLIFIED_LIMIT_EUR, 3000);
  assert.equal(
    resolveDefaultInvoiceFormat({ totalAmount: 850, simplifiedLimitEur: 3000, configuredDefault: INVOICE_FORMATS.SIMPLIFIED }),
    INVOICE_FORMATS.SIMPLIFIED
  );
  assert.equal(
    resolveDefaultInvoiceFormat({ totalAmount: 3000, simplifiedLimitEur: 3000, configuredDefault: INVOICE_FORMATS.SIMPLIFIED }),
    INVOICE_FORMATS.SIMPLIFIED
  );
  assert.equal(
    resolveDefaultInvoiceFormat({ totalAmount: 3000.01, simplifiedLimitEur: 3000, configuredDefault: INVOICE_FORMATS.SIMPLIFIED }),
    INVOICE_FORMATS.COMPLETE
  );
  assert.equal(
    resolveDefaultInvoiceFormat({ totalAmount: 850, simplifiedLimitEur: 3000, configuredDefault: INVOICE_FORMATS.COMPLETE }),
    INVOICE_FORMATS.COMPLETE
  );
});

test('F6.3.2: IVA automático AEAT (10 % <= 30 noches, exento > 30 noches y exento devengo < 01/12/2026)', () => {
  const tourist = determineAutomaticTaxTreatment({ nights: 5, accrualDate: '2026-12-15' });
  assert.equal(tourist.taxTreatment, TAX_TREATMENTS.TAXABLE);
  assert.equal(tourist.vatRate, 10);

  const exactly30 = determineAutomaticTaxTreatment({ nights: 30, accrualDate: '2026-12-15' });
  assert.equal(exactly30.taxTreatment, TAX_TREATMENTS.TAXABLE);
  assert.equal(exactly30.vatRate, 10);

  const longStay = determineAutomaticTaxTreatment({ nights: 31, accrualDate: '2026-12-15' });
  assert.equal(longStay.taxTreatment, TAX_TREATMENTS.EXEMPT);
  assert.equal(longStay.vatRate, 0);
  assert.ok(longStay.exemptionReason.includes('20.Uno.23'));

  const preDecAdvance = determineAutomaticTaxTreatment({ nights: 4, accrualDate: '2026-11-20', isAdvance: true });
  assert.equal(preDecAdvance.taxTreatment, TAX_TREATMENTS.EXEMPT);
  assert.equal(preDecAdvance.vatRate, 0);
  assert.equal(preDecAdvance.ruleCode, 'PRE_START_ADVANCE_EXEMPT');
});

test('F6.3.2: Factura final tras anticipo exento anterior al 01/12/2026 no grava con IVA la parte exenta', () => {
  // Estancia total 800 €, anticipo 200 € cobrado y facturado exento antes del 01/12/2026 (base 200, IVA 0)
  // Resto 600 € gravado al 10 % IVA incluido -> base 545.45 €, IVA 54.55 €, total 600.00 €
  const r = calculateInvoiceAmounts({
    amount: 800,
    pricingMode: PRICING_MODES.VAT_INCLUDED,
    taxTreatment: TAX_TREATMENTS.TAXABLE,
    vatRate: 10,
    invoiceKind: INVOICE_KINDS.FINAL,
    previouslyInvoicedAdvance: 200,
    previouslyInvoicedAdvanceBase: 200,
    previouslyInvoicedAdvanceVat: 0,
    bookingGrossTotal: 800
  });
  assert.equal(r.valid, true);
  assert.equal(r.totalAmount, 600.0);
  assert.equal(r.taxBase, 545.45);
  assert.equal(r.vatAmount, 54.55);
  assert.equal(r.remainingAmount, 0);
});

test('F6.3.2: Factura mixta con tramo exento (< 01/12/2026) + tramo gravado 10 % y resumen fiscal exacto', () => {
  const mixed = calculateMixedInvoiceLines(
    [
      {
        concept: 'Anticipo cobrado 15/11/2026 (exento)',
        amount: 200,
        taxTreatment: TAX_TREATMENTS.EXEMPT,
        vatRate: 0,
        exemptionReason: 'Art. 20.Uno.23 LIVA'
      },
      {
        concept: 'Resto estancia diciembre 2026 (10 % IVA)',
        amount: 600,
        taxTreatment: TAX_TREATMENTS.TAXABLE,
        vatRate: 10
      }
    ],
    { pricingMode: PRICING_MODES.VAT_INCLUDED, bookingGrossTotal: 800 }
  );
  assert.equal(mixed.valid, true);
  assert.equal(mixed.isMixed, true);
  assert.equal(mixed.taxBase, 745.45);
  assert.equal(mixed.vatAmount, 54.55);
  assert.equal(mixed.totalAmount, 800.0);
  assert.equal(mixed.taxBreakdown.length, 2);

  const summary = computeFiscalSummary(
    [
      {
        status: 'issued',
        houseId: 'gredos',
        channelId: 'web',
        invoiceKind: INVOICE_KINDS.FULL,
        issueDate: '2026-12-19',
        operationDate: '2026-12-15',
        accrualDate: '2026-12-15',
        taxTreatment: mixed.taxTreatment,
        vatRate: mixed.vatRate,
        taxBase: mixed.taxBase,
        vatAmount: mixed.vatAmount,
        totalAmount: mixed.totalAmount,
        taxBreakdown: mixed.taxBreakdown
      }
    ],
    { year: '2026', quarter: 'Q4', dateBasis: 'accrualDate' }
  );
  assert.equal(summary.documentsCount, 1);
  assert.equal(summary.exemptAmount, 200.0);
  assert.equal(summary.taxableBase, 545.45);
  assert.equal(summary.vatAmount, 54.55);
  assert.equal(summary.totalAmount, 800.0);
});

test('F6.3.2: Booking/Airbnb diferencia bruto, comisión, liquidación neta y no inventa fechas de cobro', () => {
  const s = getBookingEconomicSummary({
    channelId: 'booking',
    totalAmount: 1000,
    netIncome: 820,
    deposit: 0,
    payments: [
      {
        movementType: 'payment',
        paymentScope: 'platform_net_payout',
        amount: 820,
        paymentDate: '2026-12-22',
        isReversed: false
      }
    ]
  });
  assert.equal(s.isPlatformChannel, true);
  assert.equal(s.grossAmount, 1000);
  assert.equal(s.channelCommission, 180);
  assert.equal(s.commissionRatePct, 18);
  assert.equal(s.netIncome, 820);
  assert.equal(s.platformPayoutRecorded, 820);
  assert.equal(s.platformPayoutDate, '2026-12-22');
  assert.equal(s.customerPaymentDate, null);
});
