import { createHash } from 'node:crypto';
import {
  calculateInvoiceAmounts,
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
  RECTIFICATION_TYPES,
  DEFAULT_SIMPLIFIED_LIMIT_EUR
} from '../../../src/utils/invoicingCalculator.js';
import { generateInvoicePdfBuffer } from './pdfGenerator.js';
import { createZipBuffer } from './zipBuilder.js';

export const PDF_STORAGE_BUCKET = 'invoicing-pdfs-staging';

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

function isUuid(val) {
  return typeof val === 'string' && UUID_RE.test(val.trim());
}

function cleanStr(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function cleanDate(val, fallback) {
  if (typeof val === 'string' && DATE_RE.test(val.trim())) return val.trim();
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

export function mapDbIssuedToUi(doc, lines = []) {
  const stay = doc.stay_snapshot && typeof doc.stay_snapshot === 'object' ? doc.stay_snapshot : {};
  const primaryLine = Array.isArray(lines) && lines.length > 0 ? lines[0] : null;
  const vatRate = Number(((Number(doc.vat_rate_bps) || 0) / 100).toFixed(2));
  const totalAmount = centsToEuros(Number(doc.total_cents) || 0);
  const taxBase = centsToEuros(Number(doc.tax_base_cents) || 0);
  const vatAmount = centsToEuros(Number(doc.vat_amount_cents) || 0);
  const previouslyInvoicedAdvance = centsToEuros(Number(doc.previously_invoiced_advance_cents) || 0);

  return {
    id: doc.id,
    simNumber: doc.document_number,
    bookingId: doc.source_booking_id || doc.booking_id || null,
    sourcePaymentId: doc.source_payment_id || null,
    priorAdvances: Array.isArray(stay.priorAdvances) ? stay.priorAdvances : [],
    fullStayTotal: typeof stay.fullStayTotal === 'number' ? stay.fullStayTotal : null,
    bookingReference:
      stay.bookingReference ||
      (doc.source_booking_id ? `RES-${String(doc.source_booking_id).slice(0, 8).toUpperCase()}` : ''),
    houseId: doc.house_id,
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
    amountInput:
      typeof stay.amountInputCents === 'number' ? centsToEuros(stay.amountInputCents) : totalAmount,
    previouslyInvoicedAdvance,
    taxBase,
    vatAmount,
    totalAmount,
    remainingAmount:
      typeof stay.remainingAmountCents === 'number' ? centsToEuros(stay.remainingAmountCents) : 0,
    issueDate: doc.issued_at_date || doc.proposed_issue_date,
    operationDate: doc.operation_date || stay.checkIn || doc.issued_at_date,
    paymentDate: stay.paymentDate || doc.operation_date || doc.issued_at_date,
    status: doc.status,
    environmentMode: doc.environment_mode,
    version: doc.version || 1,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    customer: sanitizeCustomer(doc.customer_snapshot || {}),
    issuer: sanitizeIssuer(doc.issuer_snapshot || {}),
    pdfStatus: doc.pdf_status || 'not_generated',
    pdfGeneratedAt: doc.pdf_generated_at || null,
    pdfError: doc.pdf_error || null,
    pdfAvailable: doc.pdf_status === 'ready' && Boolean(doc.pdf_storage_path),
    pdfSha256: doc.pdf_sha256 || null
  };
}

export async function listIssuedInvoices(supabase) {
  const { data: docs, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('status', 'simulated_issued')
    .order('issued_at_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (dErr) {
    throw new Error(`No se pudieron cargar las facturas de prueba de STAGING: ${dErr.message}`);
  }
  if (!docs || docs.length === 0) return [];

  const docIds = docs.map((d) => d.id);
  const { data: allLines, error: lErr } = await supabase
    .from('invoicing_document_lines')
    .select('*')
    .in('document_id', docIds)
    .order('line_order', { ascending: true });

  if (lErr) {
    throw new Error(`No se pudieron cargar las líneas de facturas: ${lErr.message}`);
  }

  const linesByDoc = new Map();
  for (const l of allLines || []) {
    const arr = linesByDoc.get(l.document_id) || [];
    arr.push(l);
    linesByDoc.set(l.document_id, arr);
  }

  return docs.map((doc) => mapDbIssuedToUi(doc, linesByDoc.get(doc.id) || []));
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

async function generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId) {
  const fiscalYear = String(uiInvoice.issueDate || new Date().toISOString()).slice(0, 4);
  const safeNum = String(uiInvoice.simNumber || uiInvoice.id).replace(/[^A-Za-z0-9_-]/g, '_');
  const storagePath = `${uiInvoice.houseId}/${fiscalYear}/${safeNum}.pdf`;

  try {
    const pdfBuffer = await generateInvoicePdfBuffer(uiInvoice);
    const sha256 = createHash('sha256').update(pdfBuffer).digest('hex');

    const { error: uploadErr } = await supabase.storage
      .from(PDF_STORAGE_BUCKET)
      .upload(storagePath, pdfBuffer, {
        contentType: 'application/pdf',
        upsert: false
      });

    if (uploadErr && !/already exists|duplicate/i.test(uploadErr.message || '')) {
      throw new Error(`Error al subir el PDF al bucket privado: ${uploadErr.message}`);
    }

    const nowIso = new Date().toISOString();
    const { data: updatedDoc, error: updErr } = await supabase
      .from('invoicing_documents')
      .update({
        pdf_storage_bucket: PDF_STORAGE_BUCKET,
        pdf_storage_path: storagePath,
        pdf_status: 'ready',
        pdf_generated_at: nowIso,
        pdf_error: null,
        pdf_sha256: sha256,
        updated_at: nowIso
      })
      .eq('id', uiInvoice.id)
      .select('*')
      .single();

    if (updErr) {
      throw new Error(`PDF generado pero no se pudo registrar su ruta: ${updErr.message}`);
    }

    await supabase.from('invoicing_audit_log').insert({
      entity_type: 'document_pdf',
      target_document_id: uiInvoice.id,
      target_entity_id: uiInvoice.id,
      action: 'generate_pdf',
      actor_user_id: actorUserId || null,
      before_state: { pdf_status: uiInvoice.pdfStatus },
      after_state: {
        pdf_status: 'ready',
        pdf_storage_bucket: PDF_STORAGE_BUCKET,
        pdf_sha256: sha256
      }
    });

    return {
      ok: true,
      doc: updatedDoc,
      pdfError: null
    };
  } catch (err) {
    const errMsg = err?.message || 'Error al generar o almacenar el PDF.';
    const nowIso = new Date().toISOString();
    const { data: failedDoc } = await supabase
      .from('invoicing_documents')
      .update({
        pdf_status: 'failed',
        pdf_error: errMsg.slice(0, 500),
        updated_at: nowIso
      })
      .eq('id', uiInvoice.id)
      .select('*')
      .single();

    await supabase.from('invoicing_audit_log').insert({
      entity_type: 'document_pdf',
      target_document_id: uiInvoice.id,
      target_entity_id: uiInvoice.id,
      action: 'pdf_generation_failed',
      actor_user_id: actorUserId || null,
      before_state: { pdf_status: uiInvoice.pdfStatus },
      after_state: { pdf_status: 'failed', error: errMsg.slice(0, 200) }
    });

    return {
      ok: false,
      doc: failedDoc || null,
      pdfError: errMsg
    };
  }
}

export async function issueTestInvoice(supabase, payload, actorUserId) {
  if (!payload || typeof payload !== 'object') {
    throw httpError(400, 'Cuerpo de emisión inválido.');
  }

  const todayISO = new Date().toISOString().slice(0, 10);
  const draftId = isUuid(payload.id) ? payload.id.trim() : null;
  const invoiceKind = VALID_KINDS.has(payload.invoiceKind) ? payload.invoiceKind : INVOICE_KINDS.FULL;
  const isRectifying = invoiceKind === INVOICE_KINDS.RECTIFYING;

  if (isRectifying) {
    return issueRectifyingInvoice(supabase, payload, actorUserId, { draftId, todayISO });
  }

  const bookingId = isUuid(payload.bookingId) ? payload.bookingId.trim() : null;

  let bookingRow = null;
  if (bookingId) {
    const { data: bRow, error: bErr } = await supabase
      .from('bookings')
      .select('id, house_id, check_in, check_out, guest_name, channel_id, total_amount')
      .eq('id', bookingId)
      .maybeSingle();

    if (bErr) throw new Error(`Error al validar la reserva: ${bErr.message}`);
    if (!bRow) throw httpError(400, 'La reserva asociada no existe en STAGING.');
    bookingRow = bRow;
  }

  const houseId = bookingRow?.house_id || payload.houseId;
  if (!VALID_HOUSES.has(houseId)) {
    throw httpError(400, 'Alojamiento no válido.');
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
    throw httpError(400, 'Tipo de IVA no válido.');
  }

  const amountInput =
    payload.amountInput !== undefined && payload.amountInput !== null && payload.amountInput !== ''
      ? payload.amountInput
      : payload.totalAmount;

  const sourcePaymentId =
    invoiceKind === INVOICE_KINDS.ADVANCE && isUuid(payload.sourcePaymentId)
      ? payload.sourcePaymentId.trim()
      : null;

  // Consultar en servidor los anticipos efectivamente facturados (excluyendo borradores y cobros sin facturar)
  let serverPrevAdvTotal = 0;
  let serverPrevAdvBase = null;
  let serverPrevAdvVat = null;
  let serverAdvTotalCents = 0;
  let priorAdvancesSnapshot = [];

  if (bookingId) {
    const { data: bkDocs } = await supabase
      .from('invoicing_documents')
      .select('id, document_number, document_kind, issued_at_date, tax_base_cents, vat_amount_cents, total_cents, rectified_document_id')
      .eq('source_booking_id', bookingId)
      .eq('status', 'simulated_issued');

    const advDocs = (bkDocs || []).filter((d) => d.document_kind === 'advance');
    const advIds = new Set(advDocs.map((d) => d.id));
    const rectDocs = (bkDocs || []).filter(
      (d) => d.document_kind === 'rectifying' && d.rectified_document_id && advIds.has(d.rectified_document_id)
    );

    let advBaseCents = 0;
    let advVatCents = 0;
    let advTotalCents = 0;

    for (const a of advDocs) {
      const linkedRects = rectDocs.filter((r) => r.rectified_document_id === a.id);
      const rBase = linkedRects.reduce((acc, r) => acc + (Number(r.tax_base_cents) || 0), 0);
      const rVat = linkedRects.reduce((acc, r) => acc + (Number(r.vat_amount_cents) || 0), 0);
      const rTotal = linkedRects.reduce((acc, r) => acc + (Number(r.total_cents) || 0), 0);

      advBaseCents += (Number(a.tax_base_cents) || 0) + rBase;
      advVatCents += (Number(a.vat_amount_cents) || 0) + rVat;
      advTotalCents += (Number(a.total_cents) || 0) + rTotal;

      priorAdvancesSnapshot.push({
        id: a.id,
        simNumber: a.document_number,
        issueDate: a.issued_at_date,
        originalTotal: centsToEuros(Number(a.total_cents) || 0),
        netTotal: centsToEuros((Number(a.total_cents) || 0) + rTotal),
        hasRectifications: linkedRects.length > 0
      });
    }

    serverAdvTotalCents = Math.max(0, advTotalCents);
    if (advDocs.length > 0) {
      serverPrevAdvTotal = centsToEuros(serverAdvTotalCents);
      serverPrevAdvBase = centsToEuros(Math.max(0, advBaseCents));
      serverPrevAdvVat = centsToEuros(Math.max(0, advVatCents));
    }
  }

  // Si ya existen anticipos facturados, no permitir factura íntegra (debe emitirse Factura final)
  if (invoiceKind === INVOICE_KINDS.FULL && serverAdvTotalCents > 0) {
    throw httpError(
      400,
      'Ya existen anticipos facturados para esta reserva. Emite una Factura final para descontarlos sin duplicar bases imponibles e IVA.'
    );
  }

  const calc = calculateInvoiceAmounts({
    amount: amountInput,
    pricingMode,
    taxTreatment,
    vatRate,
    invoiceKind,
    previouslyInvoicedAdvance: invoiceKind === INVOICE_KINDS.FINAL ? serverPrevAdvTotal : 0,
    previouslyInvoicedAdvanceBase: invoiceKind === INVOICE_KINDS.FINAL ? serverPrevAdvBase : null,
    previouslyInvoicedAdvanceVat: invoiceKind === INVOICE_KINDS.FINAL ? serverPrevAdvVat : null,
    bookingGrossTotal: bookingRow ? Number(bookingRow.total_amount || 0) : null
  });

  if (invoiceKind === INVOICE_KINDS.FINAL && calc.valid && calc.totalAmount <= 0) {
    throw httpError(
      400,
      'La reserva ya está totalmente facturada mediante anticipos. No se emite otra factura económica (tratamiento documental final pendiente de validación fiscal).'
    );
  }

  if (!calc.valid || calc.totalAmount <= 0) {
    throw httpError(400, calc.error || 'El importe total de la factura debe ser mayor que 0.');
  }

  // Validar en servidor que una factura de anticipo no supere el importe total válido de la reserva
  if (invoiceKind === INVOICE_KINDS.ADVANCE && bookingRow) {
    const bookingTotalCents = Math.round(Number(bookingRow.total_amount || 0) * 100);
    const requestedAdvCents = eurosToCents(calc.totalAmount);
    if (bookingTotalCents <= 0) {
      throw httpError(
        400,
        'La reserva no tiene importe total válido (0,00 €). No se puede confirmar una factura de anticipo sin importe total de reserva.'
      );
    }
    if (serverAdvTotalCents + requestedAdvCents > bookingTotalCents) {
      throw httpError(
        400,
        `El importe del anticipo (${centsToEuros(requestedAdvCents).toFixed(2)} €) supera el importe pendiente de facturar de la reserva (${centsToEuros(Math.max(0, bookingTotalCents - serverAdvTotalCents)).toFixed(2)} €).`
      );
    }
  }

  const taxBaseCents = eurosToCents(calc.taxBase);
  const vatAmountCents = eurosToCents(calc.vatAmount);
  const totalCents = eurosToCents(calc.totalAmount);
  const prevAdvanceCents = eurosToCents(calc.previouslyInvoicedAdvance);
  const amountInputCents = eurosToCents(amountInput);
  const remainingAmountCents = eurosToCents(calc.remainingAmount);

  if (taxBaseCents + vatAmountCents !== totalCents) {
    throw httpError(400, 'Descuadre fiscal en servidor (base + IVA !== total).');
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
  if (issueDate > todayISO) {
    throw httpError(400, 'No se permiten fechas de expedición futuras.');
  }
  const operationDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.operationDate, checkIn || todayISO);
  const paymentDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.paymentDate, operationDate);

  // Validar límite de factura simplificada en servidor (400 € por defecto; ampliable a 3.000 € solo si se activa en config)
  if (invoiceFormat === INVOICE_FORMATS.SIMPLIFIED) {
    const { data: issuerRow } = await supabase
      .from('invoicing_issuer_profiles')
      .select('simplified_limit_cents')
      .eq('is_active', true)
      .maybeSingle();
    const limitEur =
      Number(issuerRow?.simplified_limit_cents) === 300000 ? 3000 : DEFAULT_SIMPLIFIED_LIMIT_EUR;
    if (calc.totalAmount > limitEur + 0.001) {
      throw httpError(
        400,
        `El importe total (${calc.totalAmount.toFixed(2)} €) supera el límite vigente de factura simplificada (${limitEur} € IVA incluido). Cambia a Factura completa.`
      );
    }
  }

  const customerSnapshot = sanitizeCustomer(payload.customer || {});
  let issuerSnapshot = sanitizeIssuer(payload.issuer || {});
  if (!issuerSnapshot.name || !issuerSnapshot.taxId || !issuerSnapshot.address) {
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

  if (
    (taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT) &&
    (!exemptReason || exemptReason.length < 8)
  ) {
    throw httpError(
      400,
      taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
        ? 'Debes indicar la referencia normativa que justifica la operación no sujeta a IVA.'
        : 'Debes indicar la referencia normativa que justifica la exención de IVA.'
    );
  }

  const completeness = evaluateDraftCompleteness({
    invoiceFormat,
    taxTreatment,
    exemptionReason: exemptReason || '',
    concept,
    totalAmount: calc.totalAmount,
    customer: customerSnapshot,
    issuer: issuerSnapshot
  });

  if (!completeness.isComplete) {
    throw httpError(
      400,
      `Faltan datos obligatorios para confirmar la factura de prueba: ${completeness.missingFields.join(', ')}.`
    );
  }

  const staySnapshot = {
    bookingReference:
      cleanStr(payload.bookingReference, 60) ||
      (bookingId ? `RES-${bookingId.slice(0, 8).toUpperCase()}` : ''),
    guestName: bookingRow?.guest_name || cleanStr(payload.guestName, 200) || customerSnapshot.name,
    channelId: bookingRow?.channel_id || cleanStr(payload.channelId, 40) || 'web',
    checkIn,
    checkOut,
    nights,
    invoiceFormat,
    pricingMode,
    amountInputCents,
    remainingAmountCents,
    paymentDate,
    ...(invoiceKind === INVOICE_KINDS.FINAL
      ? {
          fullStayTotal: centsToEuros(amountInputCents),
          priorAdvances: priorAdvancesSnapshot
        }
      : {})
  };

  // Transacción atómica en PostgreSQL (numeración SIM + snapshots + líneas + auditoría)
  const { data: issuedRow, error: rpcErr } = await supabase.rpc('invoicing_issue_test_invoice', {
    p_actor_user_id: actorUserId || null,
    p_draft_id: draftId,
    p_booking_id: bookingId,
    p_house_id: houseId,
    p_document_kind: invoiceKind,
    p_issue_date: issueDate,
    p_operation_date: operationDate,
    p_tax_treatment: taxTreatment,
    p_vat_rate_bps: Math.round(calc.vatRate * 100),
    p_exempt_reason: exemptReason,
    p_tax_base_cents: taxBaseCents,
    p_vat_amount_cents: vatAmountCents,
    p_total_cents: totalCents,
    p_previously_invoiced_advance_cents: prevAdvanceCents,
    p_issuer_snapshot: issuerSnapshot,
    p_customer_snapshot: customerSnapshot,
    p_stay_snapshot: staySnapshot,
    p_concept: concept,
    p_source_payment_id: sourcePaymentId
  });

  if (rpcErr) {
    const msg = rpcErr.message || '';
    if (msg.includes('ISSUE_DATE_IN_FUTURE')) {
      throw httpError(400, 'No se permiten fechas de expedición futuras.');
    }
    if (msg.includes('ISSUE_DATE_BEFORE_LAST_IN_SERIES')) {
      const lastDate = msg.split(':').slice(1).join(':').trim();
      throw httpError(
        400,
        `La fecha de emisión no puede ser anterior a la última factura emitida en esta serie (${lastDate || 'ver historial'}).`
      );
    }
    if (msg.includes('PAYMENT_ALREADY_INVOICED')) {
      throw httpError(409, 'Este cobro de anticipo ya ha sido facturado anteriormente.');
    }
    if (msg.includes('PAYMENT_REVERSED')) {
      throw httpError(409, 'No se puede facturar un cobro que ya fue revertido.');
    }
    if (msg.includes('ALREADY_ISSUED')) {
      throw httpError(409, 'Este documento ya fue confirmado anteriormente.');
    }
    if (msg.includes('DUPLICATE_BOOKING_INVOICE')) {
      throw httpError(409, 'Ya existe una factura de prueba confirmada para esta reserva.');
    }
    if (msg.includes('DRAFT_NOT_FOUND')) {
      throw httpError(404, 'El borrador indicado no existe o ya fue eliminado.');
    }
    if (msg.includes('invoicing_issue_test_invoice')) {
      throw httpError(
        500,
        'Falta ejecutar el script SQL de F3.1 (f3_1_invoicing_emission_staging.sql) en STAGING.'
      );
    }
    throw new Error(`No se pudo confirmar la factura de prueba: ${msg}`);
  }

  const lines = [{ concept }];
  let uiInvoice = mapDbIssuedToUi(issuedRow, lines);

  // Generar y almacenar PDF en bucket privado (si falla, se conserva la factura sin re-emitir)
  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId);
  if (pdfResult.doc) {
    uiInvoice = mapDbIssuedToUi(pdfResult.doc, lines);
  }

  return {
    invoice: uiInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError
  };
}

async function issueRectifyingInvoice(supabase, payload, actorUserId, { draftId, todayISO }) {
  const rectId = isUuid(payload.rectifiedDocumentId) ? payload.rectifiedDocumentId.trim() : null;
  if (!rectId) {
    throw httpError(400, 'Debes indicar la factura original que se rectifica.');
  }

  const { data: orig, error: origErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('id', rectId)
    .maybeSingle();

  if (origErr) throw new Error(`Error al localizar la factura original: ${origErr.message}`);
  if (!orig || orig.status !== 'simulated_issued' || orig.document_kind === 'rectifying') {
    throw httpError(400, 'Solo se pueden rectificar facturas confirmadas ordinarias.');
  }

  const { data: prevRects } = await supabase
    .from('invoicing_documents')
    .select('tax_base_cents, vat_amount_cents, total_cents')
    .eq('rectified_document_id', orig.id)
    .eq('status', 'simulated_issued');

  const curBaseCents =
    Number(orig.tax_base_cents || 0) +
    (prevRects || []).reduce((acc, r) => acc + Number(r.tax_base_cents || 0), 0);
  const curVatCents =
    Number(orig.vat_amount_cents || 0) +
    (prevRects || []).reduce((acc, r) => acc + Number(r.vat_amount_cents || 0), 0);
  const curTotalCents =
    Number(orig.total_cents || 0) +
    (prevRects || []).reduce((acc, r) => acc + Number(r.total_cents || 0), 0);

  const rectificationMode = VALID_RECT_MODES.has(payload.rectificationMode)
    ? payload.rectificationMode
    : RECTIFICATION_MODES.DIFFERENCES;
  const rectificationType = VALID_RECT_TYPES.has(payload.rectificationType)
    ? payload.rectificationType
    : RECTIFICATION_TYPES.PARTIAL_REDUCTION;
  const rectificationReason = cleanStr(payload.rectificationReason, 600);
  if (!rectificationReason || rectificationReason.length < 5) {
    throw httpError(400, 'El motivo de rectificación es obligatorio (mínimo 5 caracteres).');
  }

  const invoiceFormat = VALID_FORMATS.has(payload.invoiceFormat)
    ? payload.invoiceFormat
    : orig.stay_snapshot?.invoiceFormat || INVOICE_FORMATS.COMPLETE;
  const pricingMode = VALID_PRICING.has(payload.pricingMode)
    ? payload.pricingMode
    : PRICING_MODES.VAT_INCLUDED;
  const taxTreatment = VALID_TAX_TREATMENTS.has(payload.taxTreatment)
    ? payload.taxTreatment
    : orig.tax_treatment || TAX_TREATMENTS.TAXABLE;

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
    throw httpError(400, 'Tipo de IVA no válido.');
  }

  const amountInput =
    payload.amountInput !== undefined && payload.amountInput !== null && payload.amountInput !== ''
      ? payload.amountInput
      : payload.totalAmount;

  const calc = calculateRectificationAmounts({
    rectificationType,
    rectificationMode,
    amount: amountInput,
    pricingMode,
    taxTreatment,
    vatRate,
    currentEffectiveBase: centsToEuros(curBaseCents),
    currentEffectiveVat: centsToEuros(curVatCents),
    currentEffectiveTotal: centsToEuros(curTotalCents)
  });

  if (!calc.valid) {
    throw httpError(400, calc.error || 'Importes de rectificación no válidos.');
  }

  const taxBaseCents = eurosToCents(calc.taxBase);
  const vatAmountCents = eurosToCents(calc.vatAmount);
  const totalCents = eurosToCents(calc.totalAmount);
  if (taxBaseCents + vatAmountCents !== totalCents) {
    throw httpError(400, 'Descuadre fiscal en rectificativa (base + IVA !== total).');
  }

  const issueDate = cleanDate(payload.issueDate, todayISO);
  if (issueDate > todayISO) {
    throw httpError(400, 'No se permiten fechas de expedición futuras en facturas rectificativas.');
  }
  const operationDate = cleanDate(payload.operationDate, orig.operation_date || orig.issued_at_date || todayISO);
  const customerSnapshot = sanitizeCustomer(payload.customer || orig.customer_snapshot || {});
  let issuerSnapshot = sanitizeIssuer(payload.issuer || orig.issuer_snapshot || {});
  if (!issuerSnapshot.name || !issuerSnapshot.taxId || !issuerSnapshot.address) {
    const dbIssuer = await resolveDefaultIssuerSnapshot(supabase);
    issuerSnapshot = {
      ...dbIssuer,
      ...Object.fromEntries(Object.entries(issuerSnapshot).filter(([, v]) => Boolean(v)))
    };
  }

  const concept =
    cleanStr(payload.concept, 500) ||
    `Rectificación de factura ${orig.document_number}: ${rectificationReason}`;

  const exemptReason =
    taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
      ? cleanStr(payload.exemptionReason, 400) || null
      : null;

  if (
    (taxTreatment === TAX_TREATMENTS.EXEMPT || taxTreatment === TAX_TREATMENTS.NOT_SUBJECT) &&
    (!exemptReason || exemptReason.length < 8)
  ) {
    throw httpError(
      400,
      taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
        ? 'Debes indicar la referencia normativa que justifica la operación no sujeta a IVA.'
        : 'Debes indicar la referencia normativa que justifica la exención de IVA.'
    );
  }

  const completeness = evaluateDraftCompleteness({
    invoiceKind: INVOICE_KINDS.RECTIFYING,
    invoiceFormat,
    taxTreatment,
    exemptionReason: exemptReason || '',
    rectificationReason,
    concept,
    totalAmount: calc.totalAmount,
    customer: customerSnapshot,
    issuer: issuerSnapshot
  });

  if (!completeness.isComplete) {
    throw httpError(
      400,
      `Faltan datos obligatorios para confirmar la factura rectificativa: ${completeness.missingFields.join(', ')}.`
    );
  }

  const origStay = orig.stay_snapshot || {};
  const staySnapshot = {
    bookingReference: origStay.bookingReference || '',
    guestName: origStay.guestName || customerSnapshot.name,
    channelId: origStay.channelId || 'web',
    checkIn: origStay.checkIn || '',
    checkOut: origStay.checkOut || '',
    nights: origStay.nights || 1,
    invoiceFormat,
    pricingMode,
    amountInputCents: eurosToCents(amountInput || 0),
    remainingAmountCents: eurosToCents(calc.replacementTotal),
    paymentDate: operationDate,
    ...(rectificationMode === RECTIFICATION_MODES.SUBSTITUTION
      ? {
          substitutionTarget: {
            taxBase: calc.replacementBase,
            vatAmount: calc.replacementVat,
            totalAmount: calc.replacementTotal
          }
        }
      : {})
  };

  const { data: issuedRow, error: rpcErr } = await supabase.rpc('invoicing_issue_rectifying_invoice', {
    p_actor_user_id: actorUserId || null,
    p_draft_id: draftId,
    p_rectified_document_id: orig.id,
    p_rectification_mode: rectificationMode,
    p_rectification_type: rectificationType,
    p_rectification_reason: rectificationReason,
    p_issue_date: issueDate,
    p_operation_date: operationDate,
    p_tax_treatment: taxTreatment,
    p_vat_rate_bps: Math.round(calc.vatRate * 100),
    p_exempt_reason: exemptReason,
    p_tax_base_cents: taxBaseCents,
    p_vat_amount_cents: vatAmountCents,
    p_total_cents: totalCents,
    p_issuer_snapshot: issuerSnapshot,
    p_customer_snapshot: customerSnapshot,
    p_stay_snapshot: staySnapshot,
    p_concept: concept
  });

  if (rpcErr) {
    const msg = rpcErr.message || '';
    if (msg.includes('ISSUE_DATE_IN_FUTURE')) {
      throw httpError(400, 'No se permiten fechas de expedición futuras.');
    }
    if (msg.includes('ISSUE_DATE_BEFORE_LAST_IN_SERIES')) {
      const lastDate = msg.split(':').slice(1).join(':').trim();
      throw httpError(
        400,
        `La fecha de emisión no puede ser anterior a la última factura rectificativa emitida en esta serie (${lastDate || 'ver historial'}).`
      );
    }
    if (msg.includes('RECTIFICATION_EXCEEDS_BALANCE')) {
      throw httpError(400, 'La rectificación supera el saldo rectificable disponible de la factura original.');
    }
    if (msg.includes('ALREADY_ISSUED')) {
      throw httpError(409, 'Este borrador rectificativo ya fue confirmado anteriormente.');
    }
    if (msg.includes('invoicing_issue_rectifying_invoice')) {
      throw httpError(
        500,
        'Falta ejecutar el script SQL de F4.2 (f4_2_invoicing_rectifying_staging.sql) en STAGING.'
      );
    }
    throw new Error(`No se pudo confirmar la factura rectificativa: ${msg}`);
  }

  const lines = [{ concept }];
  let uiInvoice = mapDbIssuedToUi(issuedRow, lines);
  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId);
  if (pdfResult.doc) {
    uiInvoice = mapDbIssuedToUi(pdfResult.doc, lines);
  }

  return {
    invoice: uiInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError
  };
}

export async function retryInvoicePdf(supabase, documentId, actorUserId) {
  if (!isUuid(documentId)) {
    throw httpError(400, 'Identificador de factura inválido.');
  }

  const { data: doc, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('id', documentId.trim())
    .maybeSingle();

  if (dErr) throw new Error(`Error al localizar la factura: ${dErr.message}`);
  if (!doc) throw httpError(404, 'Factura no encontrada.');
  if (doc.status !== 'simulated_issued') {
    throw httpError(400, 'Solo se puede generar el PDF de facturas de prueba confirmadas.');
  }

  const { data: lines } = await supabase
    .from('invoicing_document_lines')
    .select('*')
    .eq('document_id', doc.id)
    .order('line_order', { ascending: true });

  const uiInvoice = mapDbIssuedToUi(doc, lines || []);

  // Conservar el PDF original si ya está generado y almacenado
  if (doc.pdf_status === 'ready' && doc.pdf_storage_path) {
    return { invoice: uiInvoice, pdfOk: true, pdfError: null, alreadyReady: true };
  }

  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId);
  const finalInvoice = pdfResult.doc ? mapDbIssuedToUi(pdfResult.doc, lines || []) : uiInvoice;

  return {
    invoice: finalInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError,
    alreadyReady: false
  };
}

export async function getInvoicePdfSignedUrl(supabase, documentId, { download = false } = {}) {
  if (!isUuid(documentId)) {
    throw httpError(400, 'Identificador de factura inválido.');
  }

  const { data: doc, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('id, status, document_number, pdf_storage_bucket, pdf_storage_path, pdf_status')
    .eq('id', documentId.trim())
    .maybeSingle();

  if (dErr) throw new Error(`Error al consultar la factura: ${dErr.message}`);
  if (!doc || doc.status !== 'simulated_issued') {
    throw httpError(404, 'Factura de prueba no encontrada.');
  }
  if (doc.pdf_status !== 'ready' || !doc.pdf_storage_path) {
    throw httpError(409, 'El PDF aún no está disponible. Pulsa «Reintentar PDF» para generarlo.');
  }

  const bucket = doc.pdf_storage_bucket || PDF_STORAGE_BUCKET;
  const filename = `${doc.document_number || doc.id}.pdf`;
  const options = download ? { download: filename } : undefined;

  const { data: signed, error: sErr } = await supabase.storage
    .from(bucket)
    .createSignedUrl(doc.pdf_storage_path, 300, options);

  if (sErr || !signed?.signedUrl) {
    throw new Error(`No se pudo generar el enlace temporal del PDF: ${sErr?.message || 'Error'}`);
  }

  return {
    signedUrl: signed.signedUrl,
    filename,
    expiresInSeconds: 300
  };
}

export async function buildInvoicesZip(supabase, documentIds, actorUserId, { extraFiles = [], zipName = '' } = {}) {
  const safeExtraFiles = [];
  if (Array.isArray(extraFiles)) {
    for (const f of extraFiles.slice(0, 5)) {
      if (!f || typeof f.name !== 'string' || typeof f.content !== 'string') continue;
      const cleanName = f.name.replace(/[^A-Za-z0-9._-]/g, '_');
      if (!cleanName.toLowerCase().endsWith('.csv')) continue;
      const buf = Buffer.from(f.content, 'utf8');
      if (buf.length > 2 * 1024 * 1024) continue;
      safeExtraFiles.push({ name: cleanName, data: buf });
    }
  }

  const uniqueIds = Array.isArray(documentIds)
    ? [...new Set(documentIds.filter((id) => isUuid(id)).map((id) => id.trim()))]
    : [];

  if (uniqueIds.length === 0 && safeExtraFiles.length === 0) {
    throw httpError(400, 'Selecciona al menos una factura para descargar en ZIP.');
  }
  if (uniqueIds.length > 100) {
    throw httpError(400, 'Se pueden descargar como máximo 100 facturas por archivo ZIP.');
  }

  let docs = [];
  if (uniqueIds.length > 0) {
    const { data: fetchedDocs, error: dErr } = await supabase
      .from('invoicing_documents')
      .select('id, status, document_number, pdf_storage_bucket, pdf_storage_path, pdf_status')
      .in('id', uniqueIds)
      .eq('status', 'simulated_issued')
      .order('document_number', { ascending: true });

    if (dErr) {
      throw new Error(`No se pudieron consultar las facturas seleccionadas: ${dErr.message}`);
    }
    docs = fetchedDocs || [];
    if (docs.length === 0 && safeExtraFiles.length === 0) {
      throw httpError(404, 'No se encontraron facturas confirmadas para los identificadores indicados.');
    }
  }

  const entries = [];
  const usedNames = new Set();
  const includedNumbers = [];

  for (const doc of docs) {
    if (doc.pdf_status !== 'ready' || !doc.pdf_storage_path) {
      throw httpError(
        409,
        `La factura ${doc.document_number || doc.id} aún no tiene PDF original disponible. Genera o reintenta su PDF antes de descargar el ZIP.`
      );
    }
    const bucket = doc.pdf_storage_bucket || PDF_STORAGE_BUCKET;
    const { data: blob, error: dlErr } = await supabase.storage
      .from(bucket)
      .download(doc.pdf_storage_path);

    if (dlErr || !blob) {
      throw new Error(
        `No se pudo descargar el PDF original de ${doc.document_number || doc.id}: ${dlErr?.message || 'archivo no disponible'}`
      );
    }

    const arrayBuf = await blob.arrayBuffer();
    const pdfBuf = Buffer.from(arrayBuf);
    let baseName = `${String(doc.document_number || doc.id).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
    if (usedNames.has(baseName)) {
      baseName = `${String(doc.document_number || 'doc').replace(/[^A-Za-z0-9_-]/g, '_')}_${doc.id.slice(0, 6)}.pdf`;
    }
    usedNames.add(baseName);
    entries.push({ name: baseName, data: pdfBuf });
    includedNumbers.push(doc.document_number || doc.id);
  }

  for (const extra of safeExtraFiles) {
    if (!usedNames.has(extra.name)) {
      usedNames.add(extra.name);
      entries.push(extra);
    }
  }

  const zipBuffer = createZipBuffer(entries);
  const today = new Date().toISOString().slice(0, 10);
  const cleanZipName =
    typeof zipName === 'string' && zipName.trim()
      ? zipName.trim().replace(/[^A-Za-z0-9._-]/g, '_')
      : `facturas-prueba-la-libelula-${today}.zip`;
  const filename = cleanZipName.toLowerCase().endsWith('.zip') ? cleanZipName : `${cleanZipName}.zip`;

  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'document_pdf_zip',
    target_document_id: null,
    target_entity_id: null,
    action: 'download_invoices_zip',
    actor_user_id: actorUserId || null,
    before_state: null,
    after_state: {
      count: includedNumbers.length,
      extra_csv_count: safeExtraFiles.length,
      document_numbers: includedNumbers
    }
  });

  return {
    buffer: zipBuffer,
    filename,
    includedCount: includedNumbers.length,
    totalEntries: entries.length
  };
}
