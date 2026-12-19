import { createHash } from 'node:crypto';
import { getInvoicingRuntimeConfig } from './runtimeConfig.js';
import { DEFAULT_ACCOMMODATION_ADDRESSES } from './configService.js';
import { upsertBookingCustomer, hasAnyCustomerFiscalData } from './bookingCustomersService.js';
import {
  calculateInvoiceAmounts,
  calculateMixedInvoiceLines,
  calculateRectificationAmounts,
  evaluateDraftCompleteness,
  eurosToCents,
  centsToEuros,
  buildDefaultInvoiceConcept,
  PRICING_MODES,
  TAX_TREATMENTS,
  INVOICE_KINDS,
  INVOICE_FORMATS,
  RECTIFICATION_MODES,
  RECTIFICATION_TYPES
} from '../../../src/utils/invoicingCalculator.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_HOUSES = new Set(['gredos', 'valles']);
const VALID_KINDS = new Set([
  INVOICE_KINDS.FULL,
  INVOICE_KINDS.ADVANCE,
  INVOICE_KINDS.FINAL,
  INVOICE_KINDS.RECTIFYING
]);
const VALID_RECT_MODES = new Set([RECTIFICATION_MODES.DIFFERENCES, RECTIFICATION_MODES.SUBSTITUTION]);
const VALID_RECT_TYPES = new Set([
  RECTIFICATION_TYPES.TOTAL_REVERSAL,
  RECTIFICATION_TYPES.PARTIAL_REDUCTION,
  RECTIFICATION_TYPES.AMOUNT_INCREASE,
  RECTIFICATION_TYPES.FISCAL_DATA,
  RECTIFICATION_TYPES.VAT_CORRECTION
]);
const VALID_FORMATS = new Set([INVOICE_FORMATS.COMPLETE, INVOICE_FORMATS.SIMPLIFIED]);
const VALID_PRICING = new Set([PRICING_MODES.VAT_INCLUDED, PRICING_MODES.VAT_EXCLUDED]);
const VALID_TAX_TREATMENTS = new Set([
  TAX_TREATMENTS.TAXABLE,
  TAX_TREATMENTS.TAXABLE_ZERO,
  TAX_TREATMENTS.EXEMPT,
  TAX_TREATMENTS.NOT_SUBJECT
]);

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function badRequest(message) {
  return httpError(400, message);
}

function sanitizeIdempotencyKey(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 120);
}

function computeDraftRequestHash(obj) {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function isUuid(val) {
  return typeof val === 'string' && UUID_RE.test(val.trim());
}

function cleanStr(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function cleanDate(val, fallback) {
  if (typeof val === 'string' && DATE_RE.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

function sanitizeCustomer(raw = {}) {
  return {
    name: cleanStr(raw.name, 200),
    taxId: cleanStr(raw.taxId, 40),
    address: cleanStr(raw.address, 240),
    postalCode: cleanStr(raw.postalCode, 20),
    city: cleanStr(raw.city, 120),
    province: cleanStr(raw.province, 120),
    country: cleanStr(raw.country, 80) || 'España',
    email: cleanStr(raw.email, 180)
  };
}

function sanitizeIssuer(raw = {}) {
  return {
    name: cleanStr(raw.name, 200),
    taxId: cleanStr(raw.taxId, 40),
    address: cleanStr(raw.address, 240),
    postalCode: cleanStr(raw.postalCode, 20),
    city: cleanStr(raw.city, 120),
    province: cleanStr(raw.province, 120),
    country: cleanStr(raw.country, 80) || 'España',
    email: cleanStr(raw.email, 180),
    phone: cleanStr(raw.phone, 50)
  };
}

function auditMetaFromDoc(doc) {
  if (!doc) return null;
  return {
    id: doc.id,
    status: doc.status,
    document_kind: doc.document_kind,
    house_id: doc.house_id,
    source_booking_id: doc.source_booking_id,
    tax_treatment: doc.tax_treatment,
    vat_rate_bps: doc.vat_rate_bps,
    tax_base_cents: doc.tax_base_cents,
    vat_amount_cents: doc.vat_amount_cents,
    total_cents: doc.total_cents,
    previously_invoiced_advance_cents: doc.previously_invoiced_advance_cents,
    is_complete: doc.is_complete,
    version: doc.version
  };
}

export function mapDbDraftToUi(doc, lines = []) {
  const stay = doc.stay_snapshot && typeof doc.stay_snapshot === 'object' ? doc.stay_snapshot : {};
  const primaryLine = Array.isArray(lines) && lines.length > 0 ? lines[0] : null;
  const vatRate = Number(((Number(doc.vat_rate_bps) || 0) / 100).toFixed(2));
  const totalAmount = centsToEuros(Number(doc.total_cents) || 0);
  const taxBase = centsToEuros(Number(doc.tax_base_cents) || 0);
  const vatAmount = centsToEuros(Number(doc.vat_amount_cents) || 0);
  const previouslyInvoicedAdvance = centsToEuros(Number(doc.previously_invoiced_advance_cents) || 0);
  const amountInput =
    typeof stay.amountInputCents === 'number'
      ? centsToEuros(stay.amountInputCents)
      : totalAmount;
  const remainingAmount =
    typeof stay.remainingAmountCents === 'number'
      ? centsToEuros(stay.remainingAmountCents)
      : 0;

  return {
    id: doc.id,
    bookingId: doc.source_booking_id || doc.booking_id || null,
    sourcePaymentId: doc.source_payment_id || null,
    priorAdvances: Array.isArray(stay.priorAdvances) ? stay.priorAdvances : [],
    fullStayTotal: typeof stay.fullStayTotal === 'number' ? stay.fullStayTotal : null,
    bookingReference:
      stay.bookingReference ||
      (doc.source_booking_id ? `RES-${String(doc.source_booking_id).slice(0, 8).toUpperCase()}` : ''),
    houseId: doc.house_id,
    accommodationAddress:
      stay.accommodationAddress || DEFAULT_ACCOMMODATION_ADDRESSES[doc.house_id] || '',
    channelId: stay.channelId || 'web',
    guestName: stay.guestName || doc.customer_snapshot?.name || '',
    checkIn: stay.checkIn || '',
    checkOut: stay.checkOut || '',
    nights: Number(stay.nights) || 1,
    invoiceKind: doc.document_kind,
    rectifiedDocumentId: doc.rectified_document_id || null,
    rectifiedDocumentNumber: doc.rectified_document_number || null,
    rectifiedDocumentDate: doc.rectified_document_date || null,
    rectificationMode: doc.rectification_mode || null,
    rectificationType: doc.rectification_type || null,
    rectificationReason: doc.rectification_reason || '',
    substitutionTarget: stay.substitutionTarget || null,
    invoiceFormat: stay.invoiceFormat || INVOICE_FORMATS.COMPLETE,
    pricingMode: stay.pricingMode || PRICING_MODES.VAT_INCLUDED,
    taxTreatment: doc.tax_treatment,
    vatRate,
    exemptionReason: doc.exempt_reason || '',
    concept: primaryLine?.concept || '',
    amountInput,
    previouslyInvoicedAdvance,
    taxBase,
    vatAmount,
    totalAmount,
    remainingAmount,
    issueDate: doc.proposed_issue_date,
    operationDate: doc.operation_date || stay.checkIn || doc.proposed_issue_date,
    accrualDate: stay.accrualDate || doc.operation_date || stay.checkIn || doc.proposed_issue_date,
    paymentDate: stay.customerPaymentDate || stay.paymentDate || null,
    customerPaymentDate: stay.customerPaymentDate || null,
    platformPayoutDate: stay.platformPayoutDate || null,
    taxOverrideReason: stay.taxOverrideReason || '',
    taxBreakdown: Array.isArray(stay.taxBreakdown) ? stay.taxBreakdown : null,
    mixedLines: Array.isArray(stay.mixedLines) ? stay.mixedLines : null,
    status: 'draft',
    isComplete: Boolean(doc.is_complete),
    version: doc.version || 1,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    customer: sanitizeCustomer(doc.customer_snapshot || {}),
    issuer: sanitizeIssuer(doc.issuer_snapshot || {}),
    lines: (lines || []).map((l) => ({
      id: l.id,
      lineOrder: l.line_order,
      concept: l.concept,
      quantity: Number(l.quantity) || 1,
      taxTreatment: l.tax_treatment || doc.tax_treatment,
      vatRate: Number(((Number(l.vat_rate_bps) || 0) / 100).toFixed(2)),
      unitPriceCents: Number(l.unit_price_cents) || 0,
      taxBaseCents: Number(l.tax_base_cents) || 0,
      vatAmountCents: Number(l.vat_amount_cents) || 0,
      totalCents: Number(l.total_cents) || 0,
      taxBase: centsToEuros(Number(l.tax_base_cents) || 0),
      vatAmount: centsToEuros(Number(l.vat_amount_cents) || 0),
      totalAmount: centsToEuros(Number(l.total_cents) || 0)
    }))
  };
}

export async function listDrafts(supabase) {
  const { data: docs, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('status', 'draft')
    .order('updated_at', { ascending: false });

  if (dErr) {
    throw new Error(`No se pudieron cargar los borradores de STAGING: ${dErr.message}`);
  }

  if (!docs || docs.length === 0) {
    return [];
  }

  const docIds = docs.map((d) => d.id);
  const { data: allLines, error: lErr } = await supabase
    .from('invoicing_document_lines')
    .select('*')
    .in('document_id', docIds)
    .order('line_order', { ascending: true });

  if (lErr) {
    throw new Error(`No se pudieron cargar las líneas de los borradores: ${lErr.message}`);
  }

  const linesByDoc = new Map();
  for (const line of allLines || []) {
    const arr = linesByDoc.get(line.document_id) || [];
    arr.push(line);
    linesByDoc.set(line.document_id, arr);
  }

  return docs.map((doc) => mapDbDraftToUi(doc, linesByDoc.get(doc.id) || []));
}

async function resolveDefaultIssuerSnapshot(supabase) {
  const { data } = await supabase
    .from('invoicing_issuer_profiles')
    .select('*')
    .eq('is_active', true)
    .maybeSingle();

  if (!data) return sanitizeIssuer({});
  return sanitizeIssuer({
    name: data.legal_name,
    taxId: data.tax_id,
    address: data.address_line,
    postalCode: data.postal_code,
    city: data.city,
    province: data.province,
    country: data.country_code === 'ES' ? 'España' : data.country_code,
    email: data.email || '',
    phone: data.phone || ''
  });
}

export async function saveDraft(supabase, payload, actorUserId) {
  if (!payload || typeof payload !== 'object') {
    throw badRequest('Cuerpo de borrador inválido.');
  }

  const todayISO = new Date().toISOString().slice(0, 10);
  const invoiceKind = VALID_KINDS.has(payload.invoiceKind) ? payload.invoiceKind : INVOICE_KINDS.FULL;
  const isRectifying = invoiceKind === INVOICE_KINDS.RECTIFYING;

  let originalDoc = null;
  let currentEffBaseCents = 0;
  let currentEffVatCents = 0;
  let currentEffTotalCents = 0;

  if (isRectifying) {
    const rectId = isUuid(payload.rectifiedDocumentId) ? payload.rectifiedDocumentId.trim() : null;
    if (!rectId) {
      throw badRequest('Una factura rectificativa debe referenciar una factura original confirmada.');
    }
    const { data: orig, error: origErr } = await supabase
      .from('invoicing_documents')
      .select('*')
      .eq('id', rectId)
      .maybeSingle();
    if (origErr) throw new Error(`Error al validar la factura original: ${origErr.message}`);
    if (!orig || orig.status !== getInvoicingRuntimeConfig().issuedStatus || orig.document_kind === 'rectifying') {
      throw badRequest('La factura original indicada no es una factura confirmada rectificable.');
    }
    originalDoc = orig;

    const { data: prevRects } = await supabase
      .from('invoicing_documents')
      .select('tax_base_cents, vat_amount_cents, total_cents')
      .eq('rectified_document_id', orig.id)
      .eq('status', getInvoicingRuntimeConfig().issuedStatus);

    currentEffBaseCents =
      Number(orig.tax_base_cents || 0) +
      (prevRects || []).reduce((acc, r) => acc + Number(r.tax_base_cents || 0), 0);
    currentEffVatCents =
      Number(orig.vat_amount_cents || 0) +
      (prevRects || []).reduce((acc, r) => acc + Number(r.vat_amount_cents || 0), 0);
    currentEffTotalCents =
      Number(orig.total_cents || 0) +
      (prevRects || []).reduce((acc, r) => acc + Number(r.total_cents || 0), 0);
  }

  const bookingId = originalDoc
    ? originalDoc.source_booking_id || originalDoc.booking_id || null
    : isUuid(payload.bookingId)
      ? payload.bookingId.trim()
      : null;

  let bookingRow = null;
  if (bookingId && !originalDoc) {
    const { data: bRow, error: bErr } = await supabase
      .from('bookings')
      .select('id, house_id, check_in, check_out, guest_name, channel_id, total_amount, deposit')
      .eq('id', bookingId)
      .maybeSingle();

    if (bErr) {
      throw new Error(`Error al validar la reserva asociada: ${bErr.message}`);
    }
    if (!bRow) {
      throw badRequest('La reserva asociada no existe en STAGING.');
    }
    bookingRow = bRow;
  }

  const houseId = originalDoc?.house_id || bookingRow?.house_id || payload.houseId;
  if (!VALID_HOUSES.has(houseId)) {
    throw badRequest('Alojamiento no válido (debe ser gredos o valles).');
  }

  const invoiceFormat = VALID_FORMATS.has(payload.invoiceFormat)
    ? payload.invoiceFormat
    : INVOICE_FORMATS.COMPLETE;
  const pricingMode = VALID_PRICING.has(payload.pricingMode)
    ? payload.pricingMode
    : PRICING_MODES.VAT_INCLUDED;
  const taxTreatment = VALID_TAX_TREATMENTS.has(payload.taxTreatment)
    ? payload.taxTreatment
    : TAX_TREATMENTS.TAXABLE;

  const rawVatRate = Number(payload.vatRate);
  let vatRate = 10;
  if (
    taxTreatment === TAX_TREATMENTS.EXEMPT ||
    taxTreatment === TAX_TREATMENTS.NOT_SUBJECT ||
    taxTreatment === TAX_TREATMENTS.TAXABLE_ZERO
  ) {
    vatRate = 0;
  } else if (rawVatRate === 21 || rawVatRate === 10 || rawVatRate === 0) {
    vatRate = rawVatRate;
  } else {
    throw badRequest('Tipo de IVA no válido.');
  }

  const amountInput =
    payload.amountInput !== undefined && payload.amountInput !== null && payload.amountInput !== ''
      ? payload.amountInput
      : payload.totalAmount;

  const rectificationMode = isRectifying
    ? VALID_RECT_MODES.has(payload.rectificationMode)
      ? payload.rectificationMode
      : RECTIFICATION_MODES.DIFFERENCES
    : null;
  const rectificationType = isRectifying
    ? VALID_RECT_TYPES.has(payload.rectificationType)
      ? payload.rectificationType
      : RECTIFICATION_TYPES.PARTIAL_REDUCTION
    : null;
  const rectificationReason = isRectifying ? cleanStr(payload.rectificationReason, 600) : null;

  const sourcePaymentId =
    invoiceKind === INVOICE_KINDS.ADVANCE && isUuid(payload.sourcePaymentId)
      ? payload.sourcePaymentId.trim()
      : null;

  // Nunca usar cobros sin facturar ni arrastrar el importe del propio anticipo como "anticipo previo"
  let prevAdvance = 0;
  let prevAdvanceBase = null;
  let prevAdvanceVat = null;

  if (!isRectifying && invoiceKind === INVOICE_KINDS.FINAL && bookingId) {
    const { data: bkDocs } = await supabase
      .from('invoicing_documents')
      .select('id, document_kind, tax_base_cents, vat_amount_cents, total_cents, rectified_document_id')
      .eq('source_booking_id', bookingId)
      .eq('status', getInvoicingRuntimeConfig().issuedStatus);

    const advDocs = (bkDocs || []).filter((d) => d.document_kind === 'advance');
    const advIds = new Set(advDocs.map((d) => d.id));
    const rectDocs = (bkDocs || []).filter(
      (d) => d.document_kind === 'rectifying' && d.rectified_document_id && advIds.has(d.rectified_document_id)
    );
    const totalAdvCents =
      advDocs.reduce((acc, d) => acc + (Number(d.total_cents) || 0), 0) +
      rectDocs.reduce((acc, r) => acc + (Number(r.total_cents) || 0), 0);
    const baseAdvCents =
      advDocs.reduce((acc, d) => acc + (Number(d.tax_base_cents) || 0), 0) +
      rectDocs.reduce((acc, r) => acc + (Number(r.tax_base_cents) || 0), 0);
    const vatAdvCents =
      advDocs.reduce((acc, d) => acc + (Number(d.vat_amount_cents) || 0), 0) +
      rectDocs.reduce((acc, r) => acc + (Number(r.vat_amount_cents) || 0), 0);

    prevAdvance = centsToEuros(Math.max(0, totalAdvCents));
    if (advDocs.length > 0) {
      prevAdvanceBase = centsToEuros(Math.max(0, baseAdvCents));
      prevAdvanceVat = centsToEuros(Math.max(0, vatAdvCents));
    }
  }
  const bookingGrossTotal = bookingRow ? Number(bookingRow.total_amount || 0) : null;

  const useMixedLines =
    !isRectifying && Array.isArray(payload.mixedLines) && payload.mixedLines.length > 1;

  // Cálculo y validación fiscal autoritativa en servidor (aritmética exacta en céntimos)
  const calc = isRectifying
    ? calculateRectificationAmounts({
        rectificationType,
        rectificationMode,
        amount: amountInput,
        pricingMode,
        taxTreatment,
        vatRate,
        currentEffectiveBase: centsToEuros(currentEffBaseCents),
        currentEffectiveVat: centsToEuros(currentEffVatCents),
        currentEffectiveTotal: centsToEuros(currentEffTotalCents)
      })
    : useMixedLines
      ? calculateMixedInvoiceLines(payload.mixedLines, {
          pricingMode,
          bookingGrossTotal,
          previouslyInvoicedAdvance: prevAdvance
        })
      : calculateInvoiceAmounts({
          amount: amountInput,
          pricingMode,
          taxTreatment,
          vatRate,
          invoiceKind,
          previouslyInvoicedAdvance: prevAdvance,
          previouslyInvoicedAdvanceBase: prevAdvanceBase,
          previouslyInvoicedAdvanceVat: prevAdvanceVat,
          bookingGrossTotal
        });

  if (!calc.valid) {
    throw badRequest(calc.error || 'Importes fiscales no válidos.');
  }

  const effectiveTaxTreatment = useMixedLines ? calc.taxTreatment : taxTreatment;
  const taxBaseCents = eurosToCents(calc.taxBase);
  const vatAmountCents = eurosToCents(calc.vatAmount);
  const totalCents = eurosToCents(calc.totalAmount);
  const prevAdvanceCents = eurosToCents(calc.previouslyInvoicedAdvance);
  const amountInputCents = useMixedLines ? totalCents : eurosToCents(amountInput);
  const remainingAmountCents = eurosToCents(calc.remainingAmount);

  if (taxBaseCents + vatAmountCents !== totalCents) {
    throw badRequest('Descuadre fiscal detectado en servidor (base + IVA !== total).');
  }

  const checkIn = bookingRow?.check_in || cleanDate(payload.checkIn, '');
  const checkOut = bookingRow?.check_out || cleanDate(payload.checkOut, '');
  const nights =
    checkIn && checkOut
      ? Math.max(
          1,
          Math.round((new Date(`${checkOut}T00:00:00Z`) - new Date(`${checkIn}T00:00:00Z`)) / 86400000)
        )
      : Math.max(1, Number(payload.nights) || 1);

  let linkedPaymentDate = null;
  if (invoiceKind === INVOICE_KINDS.ADVANCE && sourcePaymentId) {
    const { data: payRow } = await supabase
      .from('invoicing_payments')
      .select('payment_date')
      .eq('id', sourcePaymentId)
      .maybeSingle();
    if (payRow?.payment_date) {
      linkedPaymentDate = payRow.payment_date;
    }
  }

  const issueDate = cleanDate(payload.issueDate, todayISO);
  const operationDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.operationDate, checkIn || todayISO);
  const accrualDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.accrualDate, operationDate);
  // No inventar fecha de cobro del cliente si no existe cobro efectivo registrado
  const customerPaymentDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.customerPaymentDate || payload.paymentDate, null);
  const platformPayoutDate = cleanDate(payload.platformPayoutDate, null);
  const taxOverrideReason = cleanStr(payload.taxOverrideReason, 400);

  const customerSnapshot = sanitizeCustomer(payload.customer || {});
  let issuerSnapshot = sanitizeIssuer(payload.issuer || {});
  if (!issuerSnapshot.name || !issuerSnapshot.taxId) {
    const dbIssuer = await resolveDefaultIssuerSnapshot(supabase);
    issuerSnapshot = {
      ...dbIssuer,
      ...Object.fromEntries(Object.entries(issuerSnapshot).filter(([, v]) => Boolean(v)))
    };
  }

  const houseLabel = houseId === 'valles' ? 'La Libélula de Valles' : 'La Libélula de Gredos';
  const concept =
    cleanStr(payload.concept, 500) ||
    buildDefaultInvoiceConcept({
      houseName: houseLabel,
      checkIn,
      checkOut,
      nights,
      invoiceKind
    });

  const exemptReason =
    taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
      ? cleanStr(payload.exemptionReason, 400) || null
      : null;

  const completeness = evaluateDraftCompleteness({
    invoiceKind,
    invoiceFormat,
    taxTreatment,
    exemptionReason: exemptReason || '',
    rectificationReason: rectificationReason || '',
    concept,
    totalAmount: calc.totalAmount,
    customer: customerSnapshot,
    issuer: issuerSnapshot
  });

  const origStay = originalDoc?.stay_snapshot || {};
  let resolvedAccommodationAddress = cleanStr(payload.accommodationAddress, 400);
  if (!resolvedAccommodationAddress) {
    const { data: hRow } = await supabase
      .from('invoicing_house_profiles')
      .select('address_text')
      .eq('house_id', houseId)
      .maybeSingle();
    resolvedAccommodationAddress =
      (typeof hRow?.address_text === 'string' && hRow.address_text.trim()) ||
      origStay.accommodationAddress ||
      DEFAULT_ACCOMMODATION_ADDRESSES[houseId] ||
      '';
  }

  const staySnapshot = {
    bookingReference:
      origStay.bookingReference ||
      cleanStr(payload.bookingReference, 60) ||
      (bookingId ? `RES-${bookingId.slice(0, 8).toUpperCase()}` : ''),
    accommodationAddress: resolvedAccommodationAddress,
    guestName:
      origStay.guestName ||
      bookingRow?.guest_name ||
      cleanStr(payload.guestName, 200) ||
      customerSnapshot.name,
    channelId: origStay.channelId || bookingRow?.channel_id || cleanStr(payload.channelId, 40) || 'web',
    checkIn: origStay.checkIn || checkIn,
    checkOut: origStay.checkOut || checkOut,
    nights: origStay.nights || nights,
    invoiceFormat,
    pricingMode,
    amountInputCents,
    remainingAmountCents,
    accrualDate,
    paymentDate: customerPaymentDate,
    customerPaymentDate,
    platformPayoutDate,
    ...(taxOverrideReason ? { taxOverrideReason } : {}),
    ...(useMixedLines
      ? {
          mixedLines: calc.lines,
          taxBreakdown: calc.taxBreakdown
        }
      : {}),
    ...(isRectifying && rectificationMode === RECTIFICATION_MODES.SUBSTITUTION
      ? {
          substitutionTarget: {
            taxBase: calc.replacementBase,
            vatAmount: calc.replacementVat,
            totalAmount: calc.replacementTotal
          }
        }
      : {})
  };

  const vatRateBps = Math.round(calc.vatRate * 100);
  const draftId = isUuid(payload.id) ? payload.id.trim() : null;
  const parsedVersion = Number(payload.version);
  const expectedVersion =
    Number.isInteger(parsedVersion) && parsedVersion > 0 ? parsedVersion : null;
  const idempotencyKey = sanitizeIdempotencyKey(payload.idempotencyKey);
  const requestHash = idempotencyKey
    ? computeDraftRequestHash({
        draftId,
        expectedVersion,
        bookingId,
        sourcePaymentId,
        houseId,
        invoiceKind,
        issueDate,
        operationDate,
        taxTreatment,
        vatRateBps,
        exemptReason,
        taxBaseCents,
        vatAmountCents,
        totalCents,
        prevAdvanceCents,
        concept,
        customerSnapshot,
        rectifiedDocumentId: originalDoc ? originalDoc.id : null,
        rectificationMode,
        rectificationType,
        rectificationReason
      })
    : null;

  // Guardado atómico en PostgreSQL (cabecera + líneas + auditoría + control de versión + idempotencia)
  const rpcArgs = {
    p_actor_user_id: actorUserId || null,
    p_draft_id: draftId,
    p_expected_version: expectedVersion,
    p_idempotency_key: idempotencyKey,
    p_request_hash: requestHash,
    p_booking_id: bookingId,
    p_source_payment_id: sourcePaymentId,
    p_house_id: houseId,
    p_document_kind: invoiceKind,
    p_issue_date: issueDate,
    p_operation_date: operationDate,
    p_tax_treatment: effectiveTaxTreatment,
    p_vat_rate_bps: vatRateBps,
    p_exempt_reason: exemptReason,
    p_tax_base_cents: taxBaseCents,
    p_vat_amount_cents: vatAmountCents,
    p_total_cents: totalCents,
    p_previously_invoiced_advance_cents: prevAdvanceCents,
    p_is_complete: completeness.isComplete,
    p_issuer_snapshot: issuerSnapshot,
    p_customer_snapshot: customerSnapshot,
    p_stay_snapshot: staySnapshot,
    p_concept: concept,
    p_rectified_document_id: originalDoc ? originalDoc.id : null,
    p_rectified_document_number: originalDoc ? originalDoc.document_number : null,
    p_rectified_document_date: originalDoc ? originalDoc.issued_at_date : null,
    p_rectification_mode: rectificationMode,
    p_rectification_type: rectificationType,
    p_rectification_reason: rectificationReason
  };
  if (useMixedLines) {
    rpcArgs.p_lines = calc.lines.map((l) => ({
      line_order: l.lineOrder,
      concept: l.concept,
      quantity: l.quantity,
      unit_price_cents: l.unitPriceCents,
      tax_treatment: l.taxTreatment,
      vat_rate_bps: l.vatRateBps,
      tax_base_cents: l.taxBaseCents,
      vat_amount_cents: l.vatAmountCents,
      total_cents: l.totalCents
    }));
  }
  const { data: rpcData, error: rpcErr } = await supabase.rpc('invoicing_rpc_save_draft', rpcArgs);

  if (rpcErr) {
    const msg = rpcErr.message || '';
    if (msg.includes('VERSION_CONFLICT')) {
      throw httpError(
        409,
        'El borrador fue modificado en otra sesión o pestaña. Recarga los datos antes de volver a guardarlo para evitar sobrescribir cambios.'
      );
    }
    if (msg.includes('IDEMPOTENCY_PAYLOAD_MISMATCH')) {
      throw httpError(
        409,
        'La solicitud repetida contiene datos distintos a los ya procesados. Vuelve a intentarlo.'
      );
    }
    if (msg.includes('ALREADY_ISSUED')) {
      throw httpError(409, 'Este documento ya fue confirmado como factura y no puede editarse como borrador.');
    }
    if (msg.includes('ADMIN_AUTHORIZATION_MISMATCH')) {
      throw httpError(403, 'Usuario no autorizado en el registro de administradores.');
    }
    if (msg.includes('invoicing_rpc_save_draft')) {
      throw httpError(
        500,
        'Falta ejecutar el script SQL de F5.3 (f5_3_invoicing_integrity_staging.sql) en STAGING.'
      );
    }
    throw new Error(`No se pudo guardar el borrador de forma atómica en STAGING: ${msg}`);
  }

  if (!rpcData || !rpcData.doc) {
    throw new Error('Respuesta incompleta de la transacción de guardado de borrador.');
  }

  // MEJ-01: conservar también los datos fiscales del cliente de forma independiente a la vida del borrador
  if (bookingId && hasAnyCustomerFiscalData(customerSnapshot)) {
    try {
      await upsertBookingCustomer(
        supabase,
        { bookingId, customer: customerSnapshot },
        actorUserId,
        { silentIfMissingTable: true }
      );
    } catch (custSyncErr) {
      console.warn('[draftsService] No se pudo sincronizar invoicing_booking_customers:', custSyncErr?.message);
    }
  }

  return {
    draft: mapDbDraftToUi(rpcData.doc, Array.isArray(rpcData.lines) ? rpcData.lines : []),
    created: Boolean(rpcData.created)
  };
}

export async function deleteDraft(supabase, draftId, actorUserId) {
  if (!isUuid(draftId)) {
    throw badRequest('Identificador de borrador inválido.');
  }

  const { data: existingDoc, error: findErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('id', draftId.trim())
    .maybeSingle();

  if (findErr) {
    throw new Error(`Error al localizar el borrador: ${findErr.message}`);
  }
  if (!existingDoc) {
    const err = new Error('El borrador indicado no existe o ya fue eliminado.');
    err.statusCode = 404;
    throw err;
  }
  if (existingDoc.status !== 'draft') {
    throw httpError(409, 'Los documentos confirmados son inmutables y no pueden eliminarse.');
  }

  // MEJ-01: si el borrador existía antes de la tabla auxiliar, preservar sus datos fiscales del cliente antes de eliminar
  const draftBookingId = existingDoc.source_booking_id || existingDoc.booking_id || null;
  if (draftBookingId && hasAnyCustomerFiscalData(existingDoc.customer_snapshot)) {
    try {
      const { data: existingSavedCust } = await supabase
        .from('invoicing_booking_customers')
        .select('booking_id')
        .eq('booking_id', draftBookingId)
        .maybeSingle();
      if (!existingSavedCust) {
        await upsertBookingCustomer(
          supabase,
          { bookingId: draftBookingId, customer: existingDoc.customer_snapshot },
          actorUserId,
          { silentIfMissingTable: true }
        );
      }
    } catch (custErr) {
      console.warn('[draftsService] No se pudo respaldar customer_snapshot al eliminar borrador:', custErr?.message);
    }
  }

  // Eliminar primero las líneas y luego el documento (seguro con o sin ON DELETE CASCADE)
  const { error: delLinesErr } = await supabase
    .from('invoicing_document_lines')
    .delete()
    .eq('document_id', existingDoc.id);

  if (delLinesErr) {
    throw new Error(`No se pudieron eliminar las líneas del borrador: ${delLinesErr.message}`);
  }

  const { error: delDocErr } = await supabase
    .from('invoicing_documents')
    .delete()
    .eq('id', existingDoc.id)
    .eq('status', 'draft');

  if (delDocErr) {
    throw new Error(`No se pudo eliminar el borrador: ${delDocErr.message}`);
  }

  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'document_draft',
    target_document_id: null,
    target_entity_id: existingDoc.id,
    action: 'delete_draft',
    actor_user_id: actorUserId || null,
    before_state: auditMetaFromDoc(existingDoc),
    after_state: { deleted: true }
  });

  return { deletedId: existingDoc.id };
}
