import { createHash } from 'node:crypto';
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
  RECTIFICATION_TYPES,
  DEFAULT_SIMPLIFIED_LIMIT_EUR
} from '../../../src/utils/invoicingCalculator.js';
import { generateInvoicePdfBuffer } from './pdfGenerator.js';
import { createZipBuffer } from './zipBuilder.js';
import { getInvoicingRuntimeConfig } from './runtimeConfig.js';
import { DEFAULT_ACCOMMODATION_ADDRESSES } from './configService.js';

export const PDF_STORAGE_BUCKET = 'invoicing-pdfs-staging';
export const MAX_ZIP_PDF_COUNT = 25;
export const MAX_ZIP_BYTES = Math.floor(3.5 * 1024 * 1024); // 3,5 MB (margen seguro bajo el límite de 4,5 MB en Vercel)
export const PDF_GENERATING_STALE_MS = 2 * 60 * 1000; // 2 min: umbral para recuperar bloqueos huérfanos tras caída del servidor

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

function httpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function sanitizeIdempotencyKey(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 120);
}

function computeRequestHash(obj) {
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
    accrualDate: stay.accrualDate || doc.operation_date || stay.checkIn || doc.issued_at_date,
    paymentDate: stay.customerPaymentDate || stay.paymentDate || null,
    customerPaymentDate: stay.customerPaymentDate || null,
    platformPayoutDate: stay.platformPayoutDate || null,
    taxOverrideReason: stay.taxOverrideReason || '',
    taxBreakdown: Array.isArray(stay.taxBreakdown) ? stay.taxBreakdown : null,
    mixedLines: Array.isArray(stay.mixedLines) ? stay.mixedLines : null,
    lines: (lines || []).map((l, idx) => ({
      id: l.id || `line-${idx + 1}`,
      lineOrder: l.line_order || l.lineOrder || idx + 1,
      concept: l.concept || '',
      quantity: Number(l.quantity) || 1,
      taxTreatment: l.tax_treatment || l.taxTreatment || doc.tax_treatment,
      vatRate:
        l.vat_rate_bps !== undefined
          ? Number(((Number(l.vat_rate_bps) || 0) / 100).toFixed(2))
          : Number(l.vatRate ?? vatRate),
      exemptionReason: l.exemptionReason || '',
      taxBase:
        l.tax_base_cents !== undefined
          ? centsToEuros(Number(l.tax_base_cents) || 0)
          : Number(l.taxBase ?? taxBase),
      vatAmount:
        l.vat_amount_cents !== undefined
          ? centsToEuros(Number(l.vat_amount_cents) || 0)
          : Number(l.vatAmount ?? vatAmount),
      totalAmount:
        l.total_cents !== undefined
          ? centsToEuros(Number(l.total_cents) || 0)
          : Number(l.totalAmount ?? totalAmount)
    })),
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
  const runtime = getInvoicingRuntimeConfig();
  const { data: docs, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .eq('status', runtime.issuedStatus)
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

async function generateAndStorePdfForDoc(
  supabase,
  uiInvoice,
  actorUserId,
  { staleLockMs = PDF_GENERATING_STALE_MS } = {}
) {
  const runtime = getInvoicingRuntimeConfig();
  const targetBucket = runtime.pdfBucket;
  const fiscalYear = String(uiInvoice.issueDate || new Date().toISOString()).slice(0, 4);
  const safeNum = String(uiInvoice.simNumber || uiInvoice.id).replace(/[^A-Za-z0-9_-]/g, '_');
  const storagePath = `${uiInvoice.houseId}/${fiscalYear}/${safeNum}.pdf`;
  let recoveredFromStaleLock = false;

  // Bloqueo atómico de estado para evitar regeneraciones concurrentes o sobrescritura de un PDF ya generado
  const claimIso = new Date().toISOString();
  const { data: claimed, error: claimErr } = await supabase
    .from('invoicing_documents')
    .update({
      pdf_status: 'generating',
      pdf_error: null,
      updated_at: claimIso
    })
    .eq('id', uiInvoice.id)
    .eq('status', runtime.issuedStatus)
    .in('pdf_status', ['not_generated', 'pending', 'failed'])
    .select('id, pdf_status')
    .maybeSingle();

  if (claimErr && !/chk_invoicing_documents_pdf_status/i.test(claimErr.message || '')) {
    throw new Error(`No se pudo reservar la generación del PDF: ${claimErr.message}`);
  }

  if (!claimErr && !claimed) {
    const { data: currentDoc } = await supabase
      .from('invoicing_documents')
      .select('*')
      .eq('id', uiInvoice.id)
      .maybeSingle();

    if (currentDoc?.pdf_status === 'ready' && currentDoc.pdf_storage_path) {
      return {
        ok: true,
        doc: currentDoc,
        pdfError: null,
        alreadyReady: true,
        recoveredFromStaleLock: false
      };
    }
    if (currentDoc?.pdf_status === 'generating') {
      const updatedMs = Date.parse(currentDoc.updated_at || '');
      const ageMs = Number.isFinite(updatedMs) ? Date.now() - updatedMs : 0;
      if (ageMs < staleLockMs) {
        throw httpError(
          409,
          'La generación del PDF de esta factura ya está en curso. Espera unos segundos y recarga.'
        );
      }

      // Recuperación segura de bloqueo huérfano (CAS sobre updated_at) sin renumerar ni sobrescribir PDFs existentes
      const reclaimIso = new Date().toISOString();
      const { data: reclaimed, error: reclaimErr } = await supabase
        .from('invoicing_documents')
        .update({
          pdf_status: 'generating',
          pdf_error: 'Recuperación automática tras interrupción previa en generación de PDF',
          updated_at: reclaimIso
        })
        .eq('id', uiInvoice.id)
        .eq('status', runtime.issuedStatus)
        .eq('pdf_status', 'generating')
        .eq('updated_at', currentDoc.updated_at)
        .select('id, pdf_status')
        .maybeSingle();

      if (reclaimErr || !reclaimed) {
        throw httpError(
          409,
          'Otro proceso ya ha retomado la generación del PDF de esta factura. Espera unos segundos y recarga.'
        );
      }
      recoveredFromStaleLock = true;
    }
  }

  try {
    const pdfBuffer = await generateInvoicePdfBuffer(uiInvoice);
    let sha256 = createHash('sha256').update(pdfBuffer).digest('hex');

    const { error: uploadErr } = await supabase.storage
      .from(targetBucket)
      .upload(storagePath, pdfBuffer, {
        contentType: 'application/pdf',
        upsert: false
      });

    if (uploadErr) {
      if (/already exists|duplicate/i.test(uploadErr.message || '')) {
        // Si una ejecución previa interrumpida ya subió el PDF original, conservarlo sin sobrescribir y calcular su SHA-256 real
        const { data: existingBlob, error: existingDlErr } = await supabase.storage
          .from(targetBucket)
          .download(storagePath);
        if (existingDlErr || !existingBlob) {
          throw new Error(
            `El PDF ya existía en Storage pero no se pudo verificar su integridad: ${existingDlErr?.message || 'error'}`
          );
        }
        sha256 = createHash('sha256')
          .update(Buffer.from(await existingBlob.arrayBuffer()))
          .digest('hex');
      } else {
        throw new Error(`Error al subir el PDF al bucket privado: ${uploadErr.message}`);
      }
    }

    const nowIso = new Date().toISOString();
    const { data: updatedDoc, error: updErr } = await supabase
      .from('invoicing_documents')
      .update({
        pdf_storage_bucket: targetBucket,
        pdf_storage_path: storagePath,
        pdf_status: 'ready',
        pdf_generated_at: nowIso,
        pdf_error: null,
        pdf_sha256: sha256,
        updated_at: nowIso
      })
      .eq('id', uiInvoice.id)
      .neq('pdf_status', 'ready')
      .select('*')
      .maybeSingle();

    if (updErr) {
      throw new Error(`PDF generado pero no se pudo registrar su ruta: ${updErr.message}`);
    }

    const finalDoc =
      updatedDoc ||
      (
        await supabase
          .from('invoicing_documents')
          .select('*')
          .eq('id', uiInvoice.id)
          .single()
      ).data;

    await supabase.from('invoicing_audit_log').insert({
      entity_type: 'document_pdf',
      target_document_id: uiInvoice.id,
      target_entity_id: uiInvoice.id,
      action: recoveredFromStaleLock ? 'recover_stale_pdf_generation' : 'generate_pdf',
      actor_user_id: actorUserId || null,
      before_state: { pdf_status: uiInvoice.pdfStatus },
      after_state: {
        pdf_status: 'ready',
        pdf_storage_bucket: targetBucket,
        pdf_sha256: sha256,
        recovered_from_stale_lock: recoveredFromStaleLock
      }
    });

    return {
      ok: true,
      doc: finalDoc,
      pdfError: null,
      recoveredFromStaleLock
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
      .neq('pdf_status', 'ready')
      .select('*')
      .maybeSingle();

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

  const runtime = getInvoicingRuntimeConfig();
  if (runtime.isProductionFiscal && !runtime.fiscalEmissionEnabled) {
    throw httpError(
      403,
      'La emisión fiscal real está desactivada actualmente en el servidor. Activa INVOICING_FISCAL_EMISSION_ENABLED=true cuando estés listo para emitir facturas reales.',
      'FISCAL_EMISSION_DISABLED'
    );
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
  let hasFinalInvoice = false;
  let priorAdvancesSnapshot = [];

  if (bookingId) {
    const { data: bkDocs } = await supabase
      .from('invoicing_documents')
      .select('id, document_number, document_kind, issued_at_date, tax_base_cents, vat_amount_cents, total_cents, rectified_document_id')
      .eq('source_booking_id', bookingId)
      .eq('status', runtime.issuedStatus);

    hasFinalInvoice = (bkDocs || []).some(
      (d) => d.document_kind === 'full' || d.document_kind === 'final'
    );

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

  // Impedir anticipos posteriores a la facturación íntegra o final
  if (invoiceKind === INVOICE_KINDS.ADVANCE && hasFinalInvoice) {
    throw httpError(
      409,
      'Esta reserva ya dispone de una factura íntegra o final emitida. No se pueden emitir anticipos posteriores.'
    );
  }

  // Si ya existen anticipos facturados, no permitir factura íntegra (debe emitirse Factura final)
  if (invoiceKind === INVOICE_KINDS.FULL && serverAdvTotalCents > 0) {
    throw httpError(
      400,
      'Ya existen anticipos facturados para esta reserva. Emite una Factura final para descontarlos sin duplicar bases imponibles e IVA.'
    );
  }

  const useMixedLines =
    Array.isArray(payload.mixedLines) && payload.mixedLines.length > 1;

  const calc = useMixedLines
    ? calculateMixedInvoiceLines(payload.mixedLines, {
        pricingMode,
        bookingGrossTotal: bookingRow ? Number(bookingRow.total_amount || 0) : null,
        previouslyInvoicedAdvance: invoiceKind === INVOICE_KINDS.FINAL ? serverPrevAdvTotal : 0
      })
    : calculateInvoiceAmounts({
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

  const effectiveTaxTreatment = useMixedLines ? calc.taxTreatment : taxTreatment;
  const taxBaseCents = eurosToCents(calc.taxBase);
  const vatAmountCents = eurosToCents(calc.vatAmount);
  const totalCents = eurosToCents(calc.totalAmount);
  const prevAdvanceCents = eurosToCents(calc.previouslyInvoicedAdvance);
  const amountInputCents = useMixedLines ? totalCents : eurosToCents(amountInput);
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
  if (invoiceKind === INVOICE_KINDS.ADVANCE) {
    if (!sourcePaymentId) {
      throw httpError(
        400,
        'Para emitir una factura de anticipo es obligatorio vincular un cobro efectivo bruto registrado del cliente.'
      );
    }

    const { data: payRow, error: payErr } = await supabase
      .from('invoicing_payments')
      .select('id, source_booking_id, house_id, movement_type, payment_scope, amount_cents, payment_date')
      .eq('id', sourcePaymentId)
      .maybeSingle();

    if (payErr) throw new Error(`Error al validar el cobro de anticipo: ${payErr.message}`);
    if (!payRow) {
      throw httpError(404, 'El cobro de anticipo vinculado no existe.');
    }
    if (payRow.movement_type !== 'payment' || payRow.payment_scope !== 'gross_customer') {
      throw httpError(400, 'Solo se pueden facturar como anticipo cobros efectivos brutos del cliente.');
    }
    if (!bookingId || payRow.source_booking_id !== bookingId) {
      throw httpError(400, 'El cobro seleccionado no corresponde a la reserva que se está facturando.');
    }
    if (payRow.house_id !== houseId) {
      throw httpError(400, 'El cobro seleccionado no corresponde al mismo alojamiento de la factura.');
    }

    const { data: revRow } = await supabase
      .from('invoicing_payments')
      .select('id')
      .eq('reverses_payment_id', payRow.id)
      .maybeSingle();
    if (revRow) {
      throw httpError(409, 'No se puede facturar un cobro que ya fue revertido.');
    }

    const { data: existingAdvDoc } = await supabase
      .from('invoicing_documents')
      .select('id, document_number')
      .eq('source_payment_id', payRow.id)
      .eq('status', runtime.issuedStatus)
      .maybeSingle();
    if (existingAdvDoc) {
      throw httpError(409, `Este cobro de anticipo ya fue facturado (${existingAdvDoc.document_number || existingAdvDoc.id}).`);
    }

    if (totalCents !== Number(payRow.amount_cents)) {
      throw httpError(
        400,
        `El importe del anticipo (${centsToEuros(totalCents).toFixed(2)} €) debe coincidir exactamente con el cobro efectivo vinculado (${centsToEuros(Number(payRow.amount_cents)).toFixed(2)} €).`
      );
    }

    linkedPaymentDate = payRow.payment_date;
  }

  const issueDate = cleanDate(payload.issueDate, todayISO);
  if (issueDate > todayISO) {
    throw httpError(400, 'No se permiten fechas de expedición futuras.');
  }
  if (invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate && issueDate < linkedPaymentDate) {
    throw httpError(
      400,
      `La fecha de expedición del anticipo (${issueDate}) no puede ser anterior a la fecha del cobro efectivo (${linkedPaymentDate}).`
    );
  }
  const operationDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.operationDate, checkIn || todayISO);
  const accrualDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.accrualDate, operationDate);
  // No inventar fecha de cobro del cliente si no consta un cobro efectivo registrado
  const customerPaymentDate =
    invoiceKind === INVOICE_KINDS.ADVANCE && linkedPaymentDate
      ? linkedPaymentDate
      : cleanDate(payload.customerPaymentDate || payload.paymentDate, null);
  const platformPayoutDate = cleanDate(payload.platformPayoutDate, null);
  const taxOverrideReason = cleanStr(payload.taxOverrideReason, 400);

  // Validar límite de factura simplificada en servidor (3.000 € IVA incluido por defecto; 400 € solo si se configura expresamente)
  if (invoiceFormat === INVOICE_FORMATS.SIMPLIFIED) {
    const { data: issuerRow } = await supabase
      .from('invoicing_issuer_profiles')
      .select('simplified_limit_cents')
      .eq('is_active', true)
      .maybeSingle();
    const limitEur =
      Number(issuerRow?.simplified_limit_cents) === 40000 ? 400 : DEFAULT_SIMPLIFIED_LIMIT_EUR;
    if (calc.totalAmount > limitEur + 0.001) {
      throw httpError(
        400,
        `El importe total (${calc.totalAmount.toFixed(2)} €) supera el límite vigente de factura simplificada (${limitEur} € IVA incluido). Cambia a Factura completa.`
      );
    }
  }

  const customerSnapshot = sanitizeCustomer(payload.customer || {});
  if (invoiceFormat === INVOICE_FORMATS.SIMPLIFIED && !customerSnapshot.name) {
    customerSnapshot.name = 'Cliente particular (Factura simplificada)';
  }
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

  let resolvedAccommodationAddress = cleanStr(payload.accommodationAddress, 400);
  if (!resolvedAccommodationAddress) {
    const { data: hRow } = await supabase
      .from('invoicing_house_profiles')
      .select('address_text')
      .eq('house_id', houseId)
      .maybeSingle();
    resolvedAccommodationAddress =
      (typeof hRow?.address_text === 'string' && hRow.address_text.trim()) ||
      DEFAULT_ACCOMMODATION_ADDRESSES[houseId] ||
      '';
  }

  const staySnapshot = {
    bookingReference:
      cleanStr(payload.bookingReference, 60) ||
      (bookingId ? `RES-${bookingId.slice(0, 8).toUpperCase()}` : ''),
    accommodationAddress: resolvedAccommodationAddress,
    guestName: bookingRow?.guest_name || cleanStr(payload.guestName, 200) || customerSnapshot.name,
    channelId: bookingRow?.channel_id || cleanStr(payload.channelId, 40) || 'web',
    checkIn,
    checkOut,
    nights,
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
    ...(invoiceKind === INVOICE_KINDS.FINAL
      ? {
          fullStayTotal: centsToEuros(amountInputCents),
          priorAdvances: priorAdvancesSnapshot
        }
      : {})
  };

  const idempotencyKey = sanitizeIdempotencyKey(payload.idempotencyKey);
  const requestHash = idempotencyKey
    ? computeRequestHash({
        draftId,
        bookingId,
        houseId,
        invoiceKind,
        issueDate,
        operationDate,
        taxTreatment,
        vatRateBps: Math.round(calc.vatRate * 100),
        exemptReason,
        taxBaseCents,
        vatAmountCents,
        totalCents,
        prevAdvanceCents,
        concept,
        sourcePaymentId,
        customerSnapshot
      })
    : null;

  // Transacción atómica en PostgreSQL (emisión fiscal real en producción o simulada en STAGING)
  const issueRpcName = runtime.isProductionFiscal
    ? 'invoicing_issue_fiscal_invoice'
    : 'invoicing_issue_test_invoice';
  const issueRpcArgs = {
    p_actor_user_id: actorUserId || null,
    p_draft_id: draftId,
    p_booking_id: bookingId,
    p_house_id: houseId,
    p_document_kind: invoiceKind,
    p_issue_date: issueDate,
    p_operation_date: operationDate,
    p_tax_treatment: effectiveTaxTreatment,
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
    p_source_payment_id: sourcePaymentId,
    p_idempotency_key: idempotencyKey,
    p_request_hash: requestHash
  };
  if (useMixedLines) {
    issueRpcArgs.p_lines = calc.lines.map((l) => ({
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
  const { data: issuedRow, error: rpcErr } = await supabase.rpc(issueRpcName, issueRpcArgs);

  if (rpcErr) {
    const msg = rpcErr.message || '';
    if (msg.includes('FISCAL_SERIES_INACTIVE')) {
      throw httpError(
        403,
        'La serie fiscal definitiva (GR/VA) está inactiva en base de datos. Actívala expresamente para iniciar la facturación real.',
        'FISCAL_SERIES_INACTIVE'
      );
    }
    if (msg.includes('IDEMPOTENCY_PAYLOAD_MISMATCH')) {
      throw httpError(
        409,
        'La clave de confirmación ya se utilizó con otros importes o datos. Recarga la pantalla antes de reintentar.'
      );
    }
    if (msg.includes('ADMIN_AUTHORIZATION_MISMATCH')) {
      throw httpError(403, 'Usuario no autorizado en el registro de administradores.');
    }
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
    if (msg.includes('ADVANCES_EXIST_USE_FINAL')) {
      throw httpError(
        400,
        'Ya existen anticipos facturados para esta reserva. Emite una Factura final para descontarlos sin duplicar IVA.'
      );
    }
    if (msg.includes('BOOKING_ZERO_AMOUNT_NO_ADVANCE')) {
      throw httpError(
        400,
        'La reserva no tiene importe total válido (0,00 €). No se puede confirmar una factura de anticipo.'
      );
    }
    if (msg.includes('ADVANCE_EXCEEDS_BOOKING_BALANCE')) {
      throw httpError(
        400,
        'El importe del anticipo supera el saldo pendiente de facturar de la reserva.'
      );
    }
    if (msg.includes('ADVANCE_PAYMENT_REQUIRED')) {
      throw httpError(400, 'Para emitir una factura de anticipo es obligatorio vincular un cobro efectivo del cliente.');
    }
    if (msg.includes('BOOKING_ALREADY_FINALLY_INVOICED')) {
      throw httpError(409, 'Esta reserva ya dispone de una factura íntegra o final; no se permiten anticipos posteriores.');
    }
    if (msg.includes('PAYMENT_NOT_FOUND')) {
      throw httpError(404, 'El cobro de anticipo vinculado no existe.');
    }
    if (msg.includes('PAYMENT_NOT_ELIGIBLE')) {
      throw httpError(400, 'Solo pueden facturarse como anticipo cobros efectivos brutos del cliente.');
    }
    if (msg.includes('PAYMENT_BOOKING_MISMATCH')) {
      throw httpError(400, 'El cobro vinculado no corresponde a la reserva indicada.');
    }
    if (msg.includes('PAYMENT_HOUSE_MISMATCH') || msg.includes('BOOKING_HOUSE_MISMATCH')) {
      throw httpError(400, 'El alojamiento del cobro o reserva no coincide con el de la factura.');
    }
    if (msg.includes('ADVANCE_AMOUNT_MISMATCH_PAYMENT')) {
      throw httpError(400, 'El importe de la factura de anticipo debe coincidir exactamente con el cobro efectivo vinculado.');
    }
    if (msg.includes('ADVANCE_ISSUE_DATE_BEFORE_PAYMENT')) {
      throw httpError(400, 'La fecha de expedición del anticipo no puede ser anterior a la fecha del cobro efectivo.');
    }
    if (msg.includes('ADVANCE_OPERATION_DATE_MISMATCH')) {
      throw httpError(400, 'La fecha de operación del anticipo debe coincidir con la fecha del cobro efectivo.');
    }
    if (msg.includes('PREVIOUS_ADVANCES_MISMATCH')) {
      throw httpError(409, 'Los anticipos previos descontados no coinciden con los anticipos facturados vigentes. Recarga la pantalla e inténtalo de nuevo.');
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
        'Falta ejecutar el script SQL de F5.3 (f5_3_invoicing_integrity_staging.sql) en STAGING.'
      );
    }
    throw new Error(`No se pudo confirmar la factura de prueba: ${msg}`);
  }

  const lines = useMixedLines
    ? calc.lines.map((l) => ({
        line_order: l.lineOrder,
        concept: l.concept,
        quantity: l.quantity,
        tax_treatment: l.taxTreatment,
        vat_rate_bps: l.vatRateBps,
        tax_base_cents: l.taxBaseCents,
        vat_amount_cents: l.vatAmountCents,
        total_cents: l.totalCents
      }))
    : [{ concept }];
  let uiInvoice = mapDbIssuedToUi(issuedRow, lines);

  // Si es una respuesta idempotente cuyo PDF ya estaba listo, devolverla sin regenerar
  if (issuedRow?.pdf_status === 'ready' && issuedRow?.pdf_storage_path) {
    return {
      invoice: uiInvoice,
      pdfOk: true,
      pdfError: null,
      idempotentReplay: true
    };
  }

  // Generar y almacenar PDF en bucket privado (si falla, se conserva la factura sin re-emitir)
  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId);
  if (pdfResult.doc) {
    uiInvoice = mapDbIssuedToUi(pdfResult.doc, lines);
  }

  return {
    invoice: uiInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError,
    idempotentReplay: Boolean(pdfResult.alreadyReady)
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

  const runtime = getInvoicingRuntimeConfig();
  if (origErr) throw new Error(`Error al localizar la factura original: ${origErr.message}`);
  if (!orig || orig.status !== runtime.issuedStatus || orig.document_kind === 'rectifying') {
    throw httpError(400, 'Solo se pueden rectificar facturas confirmadas ordinarias.');
  }

  const { data: prevRects } = await supabase
    .from('invoicing_documents')
    .select('tax_base_cents, vat_amount_cents, total_cents')
    .eq('rectified_document_id', orig.id)
    .eq('status', runtime.issuedStatus);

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
    accommodationAddress:
      origStay.accommodationAddress ||
      cleanStr(payload.accommodationAddress, 400) ||
      DEFAULT_ACCOMMODATION_ADDRESSES[orig.house_id] ||
      '',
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

  const idempotencyKey = sanitizeIdempotencyKey(payload.idempotencyKey);
  const requestHash = idempotencyKey
    ? computeRequestHash({
        draftId,
        rectifiedDocumentId: orig.id,
        rectificationMode,
        rectificationType,
        rectificationReason,
        issueDate,
        operationDate,
        taxTreatment,
        vatRateBps: Math.round(calc.vatRate * 100),
        exemptReason,
        taxBaseCents,
        vatAmountCents,
        totalCents,
        concept,
        customerSnapshot
      })
    : null;

  const rectRpcName = runtime.isProductionFiscal
    ? 'invoicing_issue_fiscal_rectifying_invoice'
    : 'invoicing_issue_rectifying_invoice';
  const { data: issuedRow, error: rpcErr } = await supabase.rpc(rectRpcName, {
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
    p_concept: concept,
    p_idempotency_key: idempotencyKey,
    p_request_hash: requestHash
  });

  if (rpcErr) {
    const msg = rpcErr.message || '';
    if (msg.includes('FISCAL_SERIES_INACTIVE')) {
      throw httpError(
        403,
        'La serie rectificativa definitiva (R-GR/R-VA) está inactiva en base de datos. Actívala expresamente para emitir rectificativas reales.',
        'FISCAL_SERIES_INACTIVE'
      );
    }
    if (msg.includes('IDEMPOTENCY_PAYLOAD_MISMATCH')) {
      throw httpError(
        409,
        'La clave de confirmación rectificativa ya se utilizó con otros datos. Recarga antes de reintentar.'
      );
    }
    if (msg.includes('ADMIN_AUTHORIZATION_MISMATCH')) {
      throw httpError(403, 'Usuario no autorizado en el registro de administradores.');
    }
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
        'Falta ejecutar el script SQL de F5.3 (f5_3_invoicing_integrity_staging.sql) en STAGING.'
      );
    }
    throw new Error(`No se pudo confirmar la factura rectificativa: ${msg}`);
  }

  const lines = useMixedLines
    ? calc.lines.map((l) => ({
        line_order: l.lineOrder,
        concept: l.concept,
        quantity: l.quantity,
        tax_treatment: l.taxTreatment,
        vat_rate_bps: l.vatRateBps,
        tax_base_cents: l.taxBaseCents,
        vat_amount_cents: l.vatAmountCents,
        total_cents: l.totalCents
      }))
    : [{ concept }];
  let uiInvoice = mapDbIssuedToUi(issuedRow, lines);

  if (issuedRow?.pdf_status === 'ready' && issuedRow?.pdf_storage_path) {
    return {
      invoice: uiInvoice,
      pdfOk: true,
      pdfError: null,
      idempotentReplay: true
    };
  }

  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId);
  if (pdfResult.doc) {
    uiInvoice = mapDbIssuedToUi(pdfResult.doc, lines);
  }

  return {
    invoice: uiInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError,
    idempotentReplay: Boolean(pdfResult.alreadyReady)
  };
}

export async function retryInvoicePdf(supabase, documentId, actorUserId, options = {}) {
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
  const runtime = getInvoicingRuntimeConfig();
  if (doc.status !== runtime.issuedStatus) {
    throw httpError(400, 'Solo se puede generar el PDF de facturas confirmadas.');
  }

  const { data: lines } = await supabase
    .from('invoicing_document_lines')
    .select('*')
    .eq('document_id', doc.id)
    .order('line_order', { ascending: true });

  const uiInvoice = mapDbIssuedToUi(doc, lines || []);

  // Conservar el PDF original si ya está generado y almacenado, verificando integridad SHA-256
  if (doc.pdf_status === 'ready' && doc.pdf_storage_path) {
    const bucket = doc.pdf_storage_bucket || runtime.pdfBucket;
    const { data: blob, error: dlErr } = await supabase.storage
      .from(bucket)
      .download(doc.pdf_storage_path);

    if (dlErr || !blob) {
      throw httpError(
        409,
        `El registro indica PDF listo, pero no se ha podido verificar el archivo original en Storage (${dlErr?.message || 'no encontrado'}). No se sobrescribe automáticamente.`
      );
    }

    const actualSha = createHash('sha256')
      .update(Buffer.from(await blob.arrayBuffer()))
      .digest('hex');

    if (doc.pdf_sha256 && actualSha !== doc.pdf_sha256) {
      throw httpError(
        409,
        'Inconsistencia detectada en la huella SHA-256 del PDF original almacenado. No se sobrescribe automáticamente.'
      );
    }

    return {
      invoice: uiInvoice,
      pdfOk: true,
      pdfError: null,
      alreadyReady: true,
      integrityVerified: true
    };
  }

  const pdfResult = await generateAndStorePdfForDoc(supabase, uiInvoice, actorUserId, options);
  const finalInvoice = pdfResult.doc ? mapDbIssuedToUi(pdfResult.doc, lines || []) : uiInvoice;

  return {
    invoice: finalInvoice,
    pdfOk: pdfResult.ok,
    pdfError: pdfResult.pdfError,
    alreadyReady: Boolean(pdfResult.alreadyReady),
    recoveredFromStaleLock: Boolean(pdfResult.recoveredFromStaleLock)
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
  const runtime = getInvoicingRuntimeConfig();
  if (!doc || doc.status !== runtime.issuedStatus) {
    throw httpError(404, 'Factura no encontrada.');
  }
  if (doc.pdf_status !== 'ready' || !doc.pdf_storage_path) {
    throw httpError(409, 'El PDF aún no está disponible. Pulsa «Reintentar PDF» para generarlo.');
  }

  const bucket = doc.pdf_storage_bucket || runtime.pdfBucket;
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
  if (uniqueIds.length > MAX_ZIP_PDF_COUNT) {
    throw httpError(
      413,
      `El límite seguro por descarga ZIP es de ${MAX_ZIP_PDF_COUNT} facturas (seleccionadas: ${uniqueIds.length}). Filtra por trimestre, mes o alojamiento y descárgalas en varios lotes.`
    );
  }

  const runtime = getInvoicingRuntimeConfig();
  let docs = [];
  if (uniqueIds.length > 0) {
    const { data: fetchedDocs, error: dErr } = await supabase
      .from('invoicing_documents')
      .select('id, status, document_number, pdf_storage_bucket, pdf_storage_path, pdf_status')
      .in('id', uniqueIds)
      .eq('status', runtime.issuedStatus)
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
  let cumulativeBytes = 0;

  for (const doc of docs) {
    if (doc.pdf_status !== 'ready' || !doc.pdf_storage_path) {
      throw httpError(
        409,
        `La factura ${doc.document_number || doc.id} aún no tiene PDF original disponible. Genera o reintenta su PDF antes de descargar el ZIP.`
      );
    }
    const bucket = doc.pdf_storage_bucket || runtime.pdfBucket;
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
    cumulativeBytes += pdfBuf.length;
    if (cumulativeBytes > MAX_ZIP_BYTES) {
      throw httpError(
        413,
        'El paquete ZIP supera el límite seguro de tamaño en servidor (3,5 MB). Selecciona menos facturas o descárgalas por trimestre o alojamiento en varios lotes.'
      );
    }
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
      cumulativeBytes += extra.data.length;
      if (cumulativeBytes > MAX_ZIP_BYTES) {
        throw httpError(
          413,
          'El paquete ZIP supera el límite seguro de tamaño en servidor (3,5 MB). Descarga las facturas en varios lotes.'
        );
      }
      usedNames.add(extra.name);
      entries.push(extra);
    }
  }

  const zipBuffer = createZipBuffer(entries);
  if (zipBuffer.length > MAX_ZIP_BYTES) {
    throw httpError(
      413,
      'El archivo ZIP resultante supera el límite seguro de respuesta (3,5 MB). Descarga las facturas en lotes más pequeños.'
    );
  }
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
