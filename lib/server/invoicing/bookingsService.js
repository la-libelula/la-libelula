import { mapPaymentRowToUi } from './paymentsService.js';
import { mapClassificationRowToUi } from './bookingClassificationsService.js';
import { mapBookingCustomerRowToUi } from './bookingCustomersService.js';
import { DEFAULT_BILLING_START_DATE } from './configService.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function computeNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const d1 = new Date(`${checkIn}T00:00:00Z`);
  const d2 = new Date(`${checkOut}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return 0;
  return Math.max(0, Math.round((d2.getTime() - d1.getTime()) / (24 * 60 * 60 * 1000)));
}

function cleanGuestName(rawName) {
  const original = String(rawName || '').trim();
  const phoneMatch = original.match(/\(Tel:\s*([^)]+)\)/i);
  const phone = phoneMatch ? phoneMatch[1].trim() : '';
  const cleaned = original
    .replace(/\(Tel:[^)]*\)/gi, '')
    .replace(/\[(ESTANDAR|AHORRO|TEST-F2)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    displayName: original || 'Huésped sin nombre',
    cleanName: cleaned || original || 'Huésped sin nombre',
    phone
  };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export async function getInvoicingBookings(supabase, actorUserId = null) {
  const { data: bookingRows, error: bErr } = await supabase
    .from('bookings')
    .select('id, house_id, check_in, check_out, guest_name, channel_id, total_amount, net_income, deposit, created_at')
    .order('check_in', { ascending: true });

  if (bErr) {
    throw new Error(`No se pudieron cargar las reservas: ${bErr.message}`);
  }

  // Documentos confirmados (excluyendo borradores)
  const { data: docRows, error: dErr } = await supabase
    .from('invoicing_documents')
    .select('*')
    .neq('status', 'draft');

  if (dErr) {
    throw new Error(`No se pudieron consultar los documentos de facturación: ${dErr.message}`);
  }

  // Cobros reales registrados en invoicing_payments (nunca usar bookings.deposit como cobrado)
  const { data: paymentRows, error: pErr } = await supabase
    .from('invoicing_payments')
    .select('*')
    .order('payment_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (pErr) {
    throw new Error(`No se pudieron consultar los cobros registrados: ${pErr.message}`);
  }

  // Clasificaciones administrativas (aplazada / no facturable), tolerando entornos antes de ejecutar F5.4.1 SQL
  const classificationsByBooking = new Map();
  const { data: classRows, error: cErr } = await supabase
    .from('invoicing_booking_classifications')
    .select('*');
  if (!cErr && Array.isArray(classRows)) {
    for (const row of classRows) {
      classificationsByBooking.set(row.booking_id, mapClassificationRowToUi(row));
    }
  }

  // MEJ-01: Datos fiscales de cliente guardados de forma independiente por reserva (tolerando entornos previos)
  const savedCustomerByBooking = new Map();
  const { data: custRows, error: custErr } = await supabase
    .from('invoicing_booking_customers')
    .select('*');
  if (!custErr && Array.isArray(custRows)) {
    for (const row of custRows) {
      const mapped = mapBookingCustomerRowToUi(row);
      if (mapped) savedCustomerByBooking.set(row.booking_id, mapped);
    }
  }

  // Fallback para borradores existentes creados antes de MEJ-01: recuperar customer_snapshot si aún no existe fila en invoicing_booking_customers
  const draftCustomerByBooking = new Map();
  const { data: draftCustRows, error: dcErr } = await supabase
    .from('invoicing_documents')
    .select('source_booking_id, customer_snapshot, updated_at')
    .eq('status', 'draft')
    .not('source_booking_id', 'is', null)
    .order('updated_at', { ascending: false });
  if (!dcErr && Array.isArray(draftCustRows)) {
    for (const d of draftCustRows) {
      if (!d.source_booking_id || draftCustomerByBooking.has(d.source_booking_id)) continue;
      const snap = d.customer_snapshot;
      if (
        snap &&
        typeof snap === 'object' &&
        (snap.name || snap.taxId || snap.address || snap.postalCode || snap.city || snap.province || snap.email)
      ) {
        draftCustomerByBooking.set(d.source_booking_id, {
          name: String(snap.name || '').trim(),
          taxId: String(snap.taxId || '').trim(),
          address: String(snap.address || '').trim(),
          postalCode: String(snap.postalCode || '').trim(),
          city: String(snap.city || '').trim(),
          province: String(snap.province || '').trim(),
          country: String(snap.country || '').trim() || 'España',
          email: String(snap.email || '').trim()
        });
      }
    }
  }

  const reversedPaymentIds = new Set(
    (paymentRows || []).filter((r) => r.reverses_payment_id).map((r) => r.reverses_payment_id)
  );
  const invoicedByPayment = new Map();
  const rectByOriginalId = new Map();
  const advanceDocIds = new Set();

  for (const doc of docRows || []) {
    if (doc.source_payment_id) {
      invoicedByPayment.set(doc.source_payment_id, doc);
    }
    if (doc.document_kind === 'advance') {
      advanceDocIds.add(doc.id);
    }
    if (doc.document_kind === 'rectifying' && doc.rectified_document_id) {
      const list = rectByOriginalId.get(doc.rectified_document_id) || [];
      list.push(doc);
      rectByOriginalId.set(doc.rectified_document_id, list);
    }
  }

  const paymentsByBooking = new Map();
  const collectedByBookingCents = new Map();
  const platformPayoutByBookingCents = new Map();
  const latestCustomerPayDateByBooking = new Map();
  const latestPlatformPayoutDateByBooking = new Map();
  for (const p of paymentRows || []) {
    const bid = p.source_booking_id || p.booking_id;
    if (!bid) continue;
    const mapped = mapPaymentRowToUi(p, {
      reversedIds: reversedPaymentIds,
      invoicedByPayment
    });
    const list = paymentsByBooking.get(bid) || [];
    list.push(mapped);
    paymentsByBooking.set(bid, list);

    // Solo movimientos de cobro bruto del cliente suman al total cobrado del cliente
    if (p.payment_scope === 'gross_customer') {
      const prev = collectedByBookingCents.get(bid) || 0;
      collectedByBookingCents.set(bid, prev + (Number(p.amount_cents) || 0));
      if (p.movement_type === 'payment' && !reversedPaymentIds.has(p.id) && p.payment_date) {
        const curMax = latestCustomerPayDateByBooking.get(bid);
        if (!curMax || p.payment_date > curMax) {
          latestCustomerPayDateByBooking.set(bid, p.payment_date);
        }
      }
    } else if (p.payment_scope === 'platform_net_payout') {
      const prevNet = platformPayoutByBookingCents.get(bid) || 0;
      platformPayoutByBookingCents.set(bid, prevNet + (Number(p.amount_cents) || 0));
      if (p.movement_type === 'payment' && !reversedPaymentIds.has(p.id) && p.payment_date) {
        const curMaxNet = latestPlatformPayoutDateByBooking.get(bid);
        if (!curMaxNet || p.payment_date > curMaxNet) {
          latestPlatformPayoutDateByBooking.set(bid, p.payment_date);
        }
      }
    }
  }

  const invoicedByBooking = new Map();
  const latestCustomerByBooking = new Map();

  // Ordenar documentos confirmados del más antiguo al más reciente para que la última
  // factura (o rectificativa posterior de datos fiscales) prevalezca por source_booking_id
  const sortedDocs = [...(docRows || [])].sort((a, b) => {
    const dCmp = String(a.issued_at_date || '').localeCompare(String(b.issued_at_date || ''));
    if (dCmp !== 0) return dCmp;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });

  for (const doc of sortedDocs) {
    if (!doc.source_booking_id) continue;

    // Capturar último snapshot fiscal válido de cliente para esta misma reserva (nunca por coincidencia de nombre)
    const snap = doc.customer_snapshot;
    if (
      snap &&
      typeof snap === 'object' &&
      typeof snap.name === 'string' &&
      snap.name.trim().length > 0 &&
      (snap.taxId || snap.address || snap.postalCode || snap.city || snap.province || snap.email)
    ) {
      latestCustomerByBooking.set(doc.source_booking_id, {
        name: String(snap.name || '').trim(),
        taxId: String(snap.taxId || '').trim(),
        address: String(snap.address || '').trim(),
        postalCode: String(snap.postalCode || '').trim(),
        city: String(snap.city || '').trim(),
        province: String(snap.province || '').trim(),
        country: String(snap.country || '').trim() || 'España',
        email: String(snap.email || '').trim()
      });
    }

    const prev = invoicedByBooking.get(doc.source_booking_id) || {
      totalCents: 0,
      advanceCents: 0,
      advanceBaseCents: 0,
      advanceVatCents: 0,
      advanceInvoices: []
    };

    if (doc.document_kind === 'rectifying') {
      // Solo las rectificativas vinculadas a un anticipo ajustan el anticipo neto facturado
      if (doc.rectified_document_id && advanceDocIds.has(doc.rectified_document_id)) {
        prev.totalCents += Number(doc.total_cents) || 0;
        prev.advanceCents += Number(doc.total_cents) || 0;
        prev.advanceBaseCents += Number(doc.tax_base_cents) || 0;
        prev.advanceVatCents += Number(doc.vat_amount_cents) || 0;
      }
      invoicedByBooking.set(doc.source_booking_id, prev);
      continue;
    }

    const cents = Number(doc.total_cents) || 0;
    prev.totalCents += cents;
    if (doc.document_kind === 'advance') {
      const linkedRects = rectByOriginalId.get(doc.id) || [];
      const rectDeltaCents = linkedRects.reduce((acc, r) => acc + (Number(r.total_cents) || 0), 0);
      prev.advanceCents += cents;
      prev.advanceBaseCents += Number(doc.tax_base_cents) || 0;
      prev.advanceVatCents += Number(doc.vat_amount_cents) || 0;
      prev.advanceInvoices.push({
        id: doc.id,
        simNumber: doc.document_number,
        issueDate: doc.issued_at_date,
        originalTotal: round2(cents / 100),
        netTotal: round2((cents + rectDeltaCents) / 100),
        hasRectifications: linkedRects.length > 0
      });
    }
    invoicedByBooking.set(doc.source_booking_id, prev);
  }

  // Leer fecha de inicio de facturación configurada (por defecto 2026-12-01), tolerando entornos sin la columna
  let billingStartDate = DEFAULT_BILLING_START_DATE;
  const { data: issuerCfgRow, error: issuerCfgErr } = await supabase
    .from('invoicing_issuer_profiles')
    .select('billing_start_date')
    .eq('is_active', true)
    .maybeSingle();
  if (!issuerCfgErr && issuerCfgRow?.billing_start_date) {
    const rawStart = String(issuerCfgRow.billing_start_date).slice(0, 10);
    if (DATE_RE.test(rawStart)) {
      billingStartDate = rawStart;
    }
  }

  let bookingsWithAmount = 0;
  let bookingsPendingAmount = 0;
  let totalGrossCents = 0;
  let totalDepositCents = 0;
  let totalInvoicedCents = 0;
  let totalCollectedCents = 0;
  let activeBookingsCount = 0;
  let historicalBookingsCount = 0;
  let crossesBoundaryCount = 0;
  let preStartAdvanceCount = 0;
  let boundaryReviewCount = 0;

  const autoReopenTasks = [];
  const bookings = (bookingRows || []).map((b) => {
    const totalAmount = round2(b.total_amount);
    const totalCents = Math.round(totalAmount * 100);
    const netIncome = round2(b.net_income);
    const deposit = round2(b.deposit);
    const nights = computeNights(b.check_in, b.check_out);
    const { displayName, cleanName, phone } = cleanGuestName(b.guest_name);
    const docStats = invoicedByBooking.get(b.id) || {
      totalCents: 0,
      advanceCents: 0,
      advanceBaseCents: 0,
      advanceVatCents: 0,
      advanceInvoices: []
    };
    const collectedCents = Math.max(0, collectedByBookingCents.get(b.id) || 0);
    const platformPayoutCents = Math.max(0, platformPayoutByBookingCents.get(b.id) || 0);
    const pendingToCollectCents = Math.max(0, totalCents - collectedCents);
    const bookingPayments = paymentsByBooking.get(b.id) || [];
    const customerPaymentDate = latestCustomerPayDateByBooking.get(b.id) || null;
    const platformPayoutDate = latestPlatformPayoutDateByBooking.get(b.id) || null;

    // Criterio ordinario de inclusión: fecha de entrada (check_in) >= fecha de inicio de facturación
    const checkInStr = String(b.check_in || '').slice(0, 10);
    const checkOutStr = String(b.check_out || '').slice(0, 10);
    const createdDateStr = b.created_at ? String(b.created_at).slice(0, 10) : '';
    const isHistorical = Boolean(DATE_RE.test(checkInStr) && checkInStr < billingStartDate);
    const crossesBillingStartDate = Boolean(
      DATE_RE.test(checkInStr) &&
      DATE_RE.test(checkOutStr) &&
      checkInStr < billingStartDate &&
      checkOutStr > billingStartDate
    );
    const hasPreStartRecordedPayment = bookingPayments.some(
      (p) => p.movementType === 'payment' && !p.isReversed && p.paymentDate && p.paymentDate < billingStartDate
    );
    const hasPreStartDepositIndicator = Boolean(
      !isHistorical &&
      deposit > 0 &&
      DATE_RE.test(createdDateStr) &&
      createdDateStr < billingStartDate
    );
    const hasPreStartAdvance = hasPreStartRecordedPayment || hasPreStartDepositIndicator;
    const requiresBoundaryReview = crossesBillingStartDate || (!isHistorical && hasPreStartAdvance);

    let billingClassification =
      classificationsByBooking.get(b.id) || mapClassificationRowToUi(null);

    // Si una reserva marcada como no facturable recibe posteriormente importe, anticipo o cobro,
    // pasa automáticamente a revisión fiscal (aplazada) y nunca queda oculta del importe pendiente
    if (
      billingClassification.status === 'non_billable' &&
      (totalAmount > 0 || deposit > 0 || collectedCents > 0 || docStats.totalCents > 0)
    ) {
      const nowIso = new Date().toISOString();
      const autoNotes =
        'Revisión automática: se detectó importe o cobro posterior en una reserva marcada como no facturable.';
      const prevSnapshot = { ...billingClassification };
      billingClassification = {
        status: 'deferred',
        reasonCode: 'fiscal_clarification',
        reasonLabel: 'Pendiente de aclaración fiscal',
        reviewDate: null,
        notes: autoNotes,
        classifiedAt: nowIso,
        updatedBy: null,
        autoReopened: true
      };
      autoReopenTasks.push(async () => {
        await supabase
          .from('invoicing_booking_classifications')
          .update({
            classification: 'deferred',
            reason_code: 'fiscal_clarification',
            reason_label: 'Pendiente de aclaración fiscal',
            review_date: null,
            notes: autoNotes,
            updated_at: nowIso
          })
          .eq('booking_id', b.id);
        await supabase.from('invoicing_audit_log').insert({
          entity_type: 'booking_classification',
          target_document_id: null,
          target_entity_id: b.id,
          action: 'auto_reopen_on_amount_change',
          actor_user_id: actorUserId || prevSnapshot.updatedBy || null,
          before_state: {
            classification: prevSnapshot.status,
            reason_code: prevSnapshot.reasonCode,
            notes: prevSnapshot.notes
          },
          after_state: {
            classification: 'deferred',
            reason_code: 'fiscal_clarification',
            reason_label: 'Pendiente de aclaración fiscal',
            notes: autoNotes,
            total_amount: totalAmount,
            collected_cents: collectedCents
          }
        });
      });
    }

    if (isHistorical) {
      historicalBookingsCount += 1;
    } else {
      activeBookingsCount += 1;
      if (totalAmount > 0) {
        bookingsWithAmount += 1;
      } else {
        bookingsPendingAmount += 1;
      }
      totalGrossCents += totalCents;
      totalDepositCents += Math.round(deposit * 100);
      totalInvoicedCents += Math.max(0, docStats.totalCents);
      totalCollectedCents += collectedCents;
    }
    if (crossesBillingStartDate) crossesBoundaryCount += 1;
    if (hasPreStartAdvance && !isHistorical) preStartAdvanceCount += 1;
    if (requiresBoundaryReview) boundaryReviewCount += 1;

    return {
      id: b.id,
      reference: `RES-${String(b.id).slice(0, 8).toUpperCase()}`,
      houseId: b.house_id,
      guestName: displayName,
      guestPhone: phone,
      createdAt: b.created_at || null,
      checkIn: b.check_in,
      checkOut: b.check_out,
      nights,
      channelId: b.channel_id || 'web',
      totalAmount,
      netIncome,
      deposit,
      totalCollected: round2(collectedCents / 100),
      pendingToCollect: round2(pendingToCollectCents / 100),
      platformPayoutRecorded: round2(platformPayoutCents / 100),
      customerPaymentDate,
      platformPayoutDate,
      payments: bookingPayments,
      needsAmountCompletion: totalAmount <= 0,
      invoicedAmount: round2(Math.max(0, docStats.totalCents) / 100),
      previouslyInvoicedAdvance: round2(Math.max(0, docStats.advanceCents) / 100),
      previouslyInvoicedAdvanceBase: round2(Math.max(0, docStats.advanceBaseCents) / 100),
      previouslyInvoicedAdvanceVat: round2(Math.max(0, docStats.advanceVatCents) / 100),
      advanceInvoices: docStats.advanceInvoices,
      billingClassification,
      isHistorical,
      crossesBillingStartDate,
      hasPreStartAdvance,
      requiresBoundaryReview,
      billingStartDate,
      hasSavedCustomerData: savedCustomerByBooking.has(b.id) || draftCustomerByBooking.has(b.id),
      customerDefaultsSource: savedCustomerByBooking.has(b.id)
        ? 'saved'
        : draftCustomerByBooking.has(b.id)
          ? 'draft'
          : latestCustomerByBooking.has(b.id)
            ? 'history'
            : 'booking',
      customerDefaultsFromHistory:
        savedCustomerByBooking.has(b.id) ||
        draftCustomerByBooking.has(b.id) ||
        latestCustomerByBooking.has(b.id),
      customerDefaults: savedCustomerByBooking.get(b.id) ||
        draftCustomerByBooking.get(b.id) ||
        latestCustomerByBooking.get(b.id) || {
          name: cleanName,
          taxId: '',
          address: '',
          postalCode: '',
          city: '',
          province: '',
          country: 'España',
          email: ''
        }
    };
  });

  if (autoReopenTasks.length > 0) {
    await Promise.all(autoReopenTasks.map((fn) => fn()));
  }

  return {
    bookings,
    billingStartDate,
    summary: {
      billingStartDate,
      totalBookings: activeBookingsCount,
      allBookingsCount: bookings.length,
      historicalBookingsCount,
      crossesBoundaryCount,
      preStartAdvanceCount,
      boundaryReviewCount,
      bookingsWithAmount,
      bookingsPendingAmount,
      totalGrossAmount: round2(totalGrossCents / 100),
      totalRequestedDeposit: round2(totalDepositCents / 100),
      totalCollectedAmount: round2(totalCollectedCents / 100),
      totalInvoicedAmount: round2(totalInvoicedCents / 100)
    }
  };
}
