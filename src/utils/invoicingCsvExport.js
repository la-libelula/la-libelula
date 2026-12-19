import { formatDateES, INVOICE_KINDS, TAX_TREATMENTS } from './invoicingCalculator.js';

const KIND_LABEL = {
  [INVOICE_KINDS.FULL]: 'Íntegra',
  [INVOICE_KINDS.ADVANCE]: 'Anticipo',
  [INVOICE_KINDS.FINAL]: 'Final',
  [INVOICE_KINDS.RECTIFYING]: 'Rectificativa'
};

const TAX_LABEL = {
  [TAX_TREATMENTS.TAXABLE]: 'Gravada',
  [TAX_TREATMENTS.TAXABLE_ZERO]: 'Gravada tipo 0 %',
  [TAX_TREATMENTS.EXEMPT]: 'Exenta',
  [TAX_TREATMENTS.NOT_SUBJECT]: 'No sujeta'
};

const NUMERIC_ES_RE = /^-?\d+(,\d+)?$/;

/**
 * Protege campos de texto frente a interpretación de fórmulas en Excel (CSV Formula Injection)
 * manteniendo intactos los valores numéricos legítimos (incluidos importes negativos de rectificativas).
 */
export function escapeCsvCell(value, { isNumeric = false } = {}) {
  let str = String(value ?? '').replace(/\r\n|\r|\n/g, ' ');
  if (!isNumeric && !NUMERIC_ES_RE.test(str.trim())) {
    if (/^[\s]*[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
  }
  if (/[;"\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatNumberES(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0,00';
  return num.toFixed(2).replace('.', ',');
}

/**
 * Construye un CSV compatible con Microsoft Excel en español (UTF-8 con BOM y separador ';').
 * Utiliza exclusivamente los snapshots persistidos de las facturas confirmadas.
 */
export function buildIssuedInvoicesCsv(invoices, { getHouseName, getChannelName } = {}) {
  const headers = [
    'Número factura',
    'Fecha expedición',
    'Fecha operación',
    'Fecha devengo',
    'Tipo',
    'Alojamiento',
    'Canal',
    'Ref. reserva',
    'Cliente',
    'NIF/NIE/CIF',
    'Concepto',
    'Tratamiento IVA',
    'Tipo IVA (%)',
    'Base imponible (€)',
    'Cuota IVA (€)',
    'Importe total (€)',
    'Factura rectificada',
    'Motivo rectificación',
    'Estado PDF',
    'Aviso'
  ];

  const rows = (invoices || []).map((inv) => {
    const isExempt = inv.taxTreatment === TAX_TREATMENTS.EXEMPT;
    const isNotSubject = inv.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
    const isMixed = Array.isArray(inv.taxBreakdown) && inv.taxBreakdown.length > 1;
    const isFiscalReal = inv.status === 'issued' && inv.environmentMode === 'production_fiscal';
    return [
      escapeCsvCell(inv.simNumber || ''),
      escapeCsvCell(formatDateES(inv.issueDate)),
      escapeCsvCell(formatDateES(inv.operationDate)),
      escapeCsvCell(formatDateES(inv.accrualDate || inv.operationDate)),
      escapeCsvCell(KIND_LABEL[inv.invoiceKind] || inv.invoiceKind || ''),
      escapeCsvCell(getHouseName ? getHouseName(inv.houseId) : inv.houseId || ''),
      escapeCsvCell(getChannelName ? getChannelName(inv.channelId) : inv.channelId || ''),
      escapeCsvCell(inv.bookingReference || ''),
      escapeCsvCell(inv.customer?.name || ''),
      escapeCsvCell(inv.customer?.taxId || ''),
      escapeCsvCell(inv.concept || ''),
      escapeCsvCell(isMixed ? 'Mixta (varios regímenes)' : TAX_LABEL[inv.taxTreatment] || inv.taxTreatment || ''),
      isMixed
        ? escapeCsvCell('Mixto')
        : isExempt
          ? escapeCsvCell('Exenta')
          : isNotSubject
            ? escapeCsvCell('No sujeta')
            : escapeCsvCell(formatNumberES(inv.vatRate), { isNumeric: true }),
      escapeCsvCell(formatNumberES(inv.taxBase), { isNumeric: true }),
      isExempt || isNotSubject
        ? escapeCsvCell('0,00', { isNumeric: true })
        : escapeCsvCell(formatNumberES(inv.vatAmount), { isNumeric: true }),
      escapeCsvCell(formatNumberES(inv.totalAmount), { isNumeric: true }),
      escapeCsvCell(inv.rectifiedDocumentNumber || ''),
      escapeCsvCell(inv.rectificationReason || ''),
      escapeCsvCell(inv.pdfAvailable ? 'Disponible' : inv.pdfStatus || 'Pendiente'),
      escapeCsvCell(
        isFiscalReal
          ? ''
          : inv.invoiceKind === INVOICE_KINDS.RECTIFYING
            ? 'FACTURA RECTIFICATIVA DE PRUEBA — SIN VALIDEZ FISCAL'
            : 'FACTURA DE PRUEBA — SIN VALIDEZ FISCAL'
      )
    ];
  });

  const csvBody = [headers.map((h) => escapeCsvCell(h)).join(';'), ...rows.map((r) => r.join(';'))].join('\r\n');
  return `\uFEFF${csvBody}`;
}

/**
 * Construye el CSV del resumen fiscal y trimestral desglosado para gestoría (STAGING).
 */
export function buildFiscalSummaryCsv(
  summary,
  { year = 'all', quarter = 'all', houseLabel = 'Todas las casas', channelLabel = 'Todos los canales', dateBasis = 'issueDate', getHouseName } = {}
) {
  const row = (cells) => cells.join(';');
  const t = (v) => escapeCsvCell(v);
  const n = (v) => escapeCsvCell(formatNumberES(v), { isNumeric: true });
  const c = (v) => escapeCsvCell(String(Number(v) || 0), { isNumeric: true });

  const dateBasisLabel =
    dateBasis === 'accrualDate'
      ? 'Fecha de devengo'
      : dateBasis === 'operationDate'
        ? 'Fecha de operación'
        : 'Fecha de expedición';
  const lines = [
    row([t('RESUMEN FISCAL DE PRUEBA — SIN VALIDEZ FISCAL (ENTORNO STAGING)')]),
    row([t('Aviso'), t('Documentación de prueba. No constituye liquidación fiscal definitiva (pendiente validación normativa F5).')]),
    row([t('Ejercicio'), t(year === 'all' ? 'Todos' : year), t('Trimestre'), t(quarter === 'all' ? 'Año completo' : quarter)]),
    row([t('Alojamiento'), t(houseLabel), t('Canal'), t(channelLabel)]),
    row([t('Criterio temporal'), t(dateBasisLabel)]),
    '',
    row([t('INDICADORES ECONÓMICOS'), t('Valor')]),
    row([t('Número de facturas emitidas'), c(summary.documentsCount)]),
    row([t('Base imponible gravada (€)'), n(summary.taxableBase)]),
    row([t('Base operaciones exentas (€)'), n(summary.exemptAmount)]),
    row([t('Cuota de IVA repercutido (€)'), n(summary.vatAmount)]),
    row([t('Total facturas positivas (€)'), n(summary.positiveTotal)]),
    row([t('Importe de rectificaciones (€)'), n(summary.rectificationsTotal)]),
    row([t('Total neto facturado (€)'), n(summary.totalAmount)]),
    '',
    row([t('DESGLOSE POR ALOJAMIENTO'), t('Facturas'), t('Base gravada (€)'), t('Exento (€)'), t('IVA (€)'), t('Total neto (€)')]),
    ...['gredos', 'valles'].map((hKey) => {
      const h = summary.byHouse?.[hKey] || {};
      return row([
        t(getHouseName ? getHouseName(hKey) : hKey),
        c(h.documentsCount),
        n(h.taxableBase),
        n(h.exemptAmount),
        n(h.vatAmount),
        n(h.totalAmount)
      ]);
    }),
    '',
    row([t('DESGLOSE POR TIPO DE IVA'), t('Facturas'), t('Base (€)'), t('IVA (€)'), t('Total (€)')]),
    ...['rate10', 'rate21', 'rate0', 'exempt', 'notSubject'].map((k) => {
      const b = summary.byTaxTreatment?.[k] || {};
      return row([t(b.label || k), c(b.documentsCount), n(b.baseAmount), n(b.vatAmount), n(b.totalAmount)]);
    }),
    '',
    row([t('DESGLOSE POR NATURALEZA'), t('Facturas'), t('Base (€)'), t('IVA (€)'), t('Total (€)')]),
    ...['full', 'advance', 'final', 'rectifying'].map((k) => {
      const b = summary.byKind?.[k] || {};
      return row([t(b.label || k), c(b.documentsCount), n(b.baseAmount), n(b.vatAmount), n(b.totalAmount)]);
    }),
    '',
    row([t('DESGLOSE POR CANAL DE RESERVA'), t('Facturas'), t('Base (€)'), t('IVA (€)'), t('Total (€)')]),
    ...Object.values(summary.byChannel || {}).map((b) =>
      row([t(b.label), c(b.documentsCount), n(b.baseAmount), n(b.vatAmount), n(b.totalAmount)])
    ),
    '',
    row([t('DESGLOSE POR MES'), t('Facturas'), t('Base (€)'), t('IVA (€)'), t('Total (€)')]),
    ...(summary.byMonth || []).map((m) =>
      row([t(m.monthKey), c(m.documentsCount), n(m.baseAmount), n(m.vatAmount), n(m.totalAmount)])
    )
  ];

  return `\uFEFF${lines.join('\r\n')}`;
}

function splitSeriesAndSeq(fullNumber = '') {
  const str = String(fullNumber || '').trim();
  const idx = str.lastIndexOf('-');
  if (idx === -1) return { series: '', number: str };
  return { series: str.slice(0, idx), number: str.slice(idx + 1) };
}

/**
 * Construye una exportación CSV independiente de Libro Registro de Facturas Expedidas
 * conforme a los campos exigibles por los arts. 62 y 63 del Reglamento del IVA (RD 1624/1992).
 * Protegida frente a interpretación de fórmulas en Excel. No es formato oficial de importación AEAT.
 */
export function buildVatRegisterCsv(invoices, { issuer = {}, getHouseName } = {}) {
  const headers = [
    'NIF Emisor',
    'Nombre / Razón social Emisor',
    'Serie',
    'Número',
    'Número completo',
    'Fecha expedición',
    'Fecha operación',
    'NIF Destinatario',
    'Nombre / Razón social Destinatario',
    'Formato',
    'Naturaleza operación',
    'Alojamiento',
    'Factura rectificada',
    'Efecto rectificativa',
    'Base imponible (€)',
    'Tipo IVA (%)',
    'Cuota IVA repercutida (€)',
    'Total factura (€)',
    'Tratamiento fiscal',
    'Referencia normativa exención/no sujeción',
    'Aviso'
  ];

  const rows = (invoices || []).map((inv) => {
    const { series, number } = splitSeriesAndSeq(inv.simNumber);
    const isExempt = inv.taxTreatment === TAX_TREATMENTS.EXEMPT;
    const isNotSubject = inv.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
    const isRect = inv.invoiceKind === INVOICE_KINDS.RECTIFYING;
    const invIssuer = inv.issuer && inv.issuer.taxId ? inv.issuer : issuer;

    const rectEffect = isRect
      ? Number(inv.totalAmount || 0) < 0
        ? 'Minoración'
        : Number(inv.totalAmount || 0) > 0
          ? 'Incremento'
          : 'Corrección sin efecto económico'
      : '';

    return [
      escapeCsvCell(invIssuer?.taxId || ''),
      escapeCsvCell(invIssuer?.name || ''),
      escapeCsvCell(series),
      escapeCsvCell(number),
      escapeCsvCell(inv.simNumber || ''),
      escapeCsvCell(formatDateES(inv.issueDate)),
      escapeCsvCell(formatDateES(inv.operationDate)),
      escapeCsvCell(inv.customer?.taxId || ''),
      escapeCsvCell(inv.customer?.name || ''),
      escapeCsvCell(inv.invoiceFormat === 'simplified' ? 'Simplificada' : 'Completa'),
      escapeCsvCell(KIND_LABEL[inv.invoiceKind] || inv.invoiceKind || ''),
      escapeCsvCell(getHouseName ? getHouseName(inv.houseId) : inv.houseId || ''),
      escapeCsvCell(inv.rectifiedDocumentNumber || ''),
      escapeCsvCell(rectEffect),
      escapeCsvCell(formatNumberES(inv.taxBase), { isNumeric: true }),
      isExempt
        ? escapeCsvCell('Exenta')
        : isNotSubject
          ? escapeCsvCell('No sujeta')
          : escapeCsvCell(formatNumberES(inv.vatRate), { isNumeric: true }),
      isExempt || isNotSubject
        ? escapeCsvCell('0,00', { isNumeric: true })
        : escapeCsvCell(formatNumberES(inv.vatAmount), { isNumeric: true }),
      escapeCsvCell(formatNumberES(inv.totalAmount), { isNumeric: true }),
      escapeCsvCell(TAX_LABEL[inv.taxTreatment] || inv.taxTreatment || ''),
      escapeCsvCell(inv.exemptionReason || ''),
      escapeCsvCell(
        'BORRADOR LIBRO REGISTRO IVA (STAGING) — SIN VALIDEZ FISCAL · Pendiente validación formato oficial AEAT'
      )
    ];
  });

  const body = [headers.map((h) => escapeCsvCell(h)).join(';'), ...rows.map((r) => r.join(';'))].join('\r\n');
  return `\uFEFF${body}`;
}
