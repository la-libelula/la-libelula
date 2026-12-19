import { supabase } from '../lib/supabase';

const INVOICING_CONFIG_ENDPOINT = '/api/auth/check?action=invoicing-config';
const INVOICING_BOOKINGS_ENDPOINT = '/api/auth/check?action=invoicing-bookings';
const INVOICING_DRAFTS_ENDPOINT = '/api/auth/check?action=invoicing-drafts';
const INVOICING_INVOICES_ENDPOINT = '/api/auth/check?action=invoicing-invoices';
const INVOICING_INVOICE_PDF_ENDPOINT = '/api/auth/check?action=invoicing-invoice-pdf';
const INVOICING_INVOICES_ZIP_ENDPOINT = '/api/auth/check?action=invoicing-invoices-zip';
const INVOICING_PAYMENTS_ENDPOINT = '/api/auth/check?action=invoicing-payments';
const INVOICING_BOOKING_CLASSIFICATION_ENDPOINT = '/api/auth/check?action=invoicing-booking-classification';
const INVOICING_BOOKING_CUSTOMER_ENDPOINT = '/api/auth/check?action=invoicing-booking-customer';

async function getAuthHeaders() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) {
    throw new Error('Sesión no disponible. Inicia sesión de nuevo para acceder a la configuración fiscal.');
  }
  return {
    Authorization: `Bearer ${session.access_token}`
  };
}

export async function fetchFiscalConfig() {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_CONFIG_ENDPOINT, {
    method: 'GET',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo cargar la configuración fiscal (HTTP ${res.status}).`);
  }
  return {
    ...(payload.config || {}),
    _runtime: payload.runtime || null
  };
}

export async function saveFiscalConfig(config) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_CONFIG_ENDPOINT, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(config)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo guardar la configuración fiscal (HTTP ${res.status}).`);
  }
  return payload.config;
}

export async function fetchInvoicingBookings() {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_BOOKINGS_ENDPOINT, {
    method: 'GET',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudieron cargar las reservas de STAGING (HTTP ${res.status}).`);
  }
  return {
    bookings: Array.isArray(payload.bookings) ? payload.bookings : [],
    summary: payload.summary || null
  };
}

export async function fetchDrafts() {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_DRAFTS_ENDPOINT, {
    method: 'GET',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudieron cargar los borradores de STAGING (HTTP ${res.status}).`);
  }
  return Array.isArray(payload.drafts) ? payload.drafts : [];
}

export async function saveDraftApi(draftPayload) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_DRAFTS_ENDPOINT, {
    method: draftPayload?.id && /^[0-9a-f-]{36}$/i.test(draftPayload.id) ? 'PUT' : 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(draftPayload)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo guardar el borrador en STAGING (HTTP ${res.status}).`);
  }
  return payload.draft;
}

export async function deleteDraftApi(draftId) {
  const headers = await getAuthHeaders();
  const res = await fetch(`${INVOICING_DRAFTS_ENDPOINT}&id=${encodeURIComponent(draftId)}`, {
    method: 'DELETE',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo eliminar el borrador en STAGING (HTTP ${res.status}).`);
  }
  return payload.deletedId;
}

export async function fetchIssuedInvoices() {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_INVOICES_ENDPOINT, {
    method: 'GET',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudieron cargar las facturas de prueba (HTTP ${res.status}).`);
  }
  return Array.isArray(payload.invoices) ? payload.invoices : [];
}

export async function issueTestInvoiceApi(invoicePayload) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_INVOICES_ENDPOINT, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(invoicePayload)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo confirmar la factura de prueba (HTTP ${res.status}).`);
  }
  return {
    invoice: payload.invoice,
    pdfOk: Boolean(payload.pdfOk),
    pdfError: payload.pdfError || null
  };
}

export async function getInvoicePdfUrlApi(documentId, { download = false } = {}) {
  const headers = await getAuthHeaders();
  const url = `${INVOICING_INVOICE_PDF_ENDPOINT}&id=${encodeURIComponent(documentId)}${download ? '&download=1' : ''}`;
  const res = await fetch(url, {
    method: 'GET',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo obtener el PDF (HTTP ${res.status}).`);
  }
  return {
    signedUrl: payload.signedUrl,
    filename: payload.filename,
    expiresInSeconds: payload.expiresInSeconds
  };
}

export async function retryInvoicePdfApi(documentId) {
  const headers = await getAuthHeaders();
  const res = await fetch(`${INVOICING_INVOICE_PDF_ENDPOINT}&id=${encodeURIComponent(documentId)}`, {
    method: 'POST',
    headers
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo regenerar el PDF (HTTP ${res.status}).`);
  }
  return {
    invoice: payload.invoice,
    pdfOk: Boolean(payload.pdfOk),
    pdfError: payload.pdfError || null
  };
}

export async function downloadInvoicesZipApi(ids, { extraFiles = [], zipName = '' } = {}) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_INVOICES_ZIP_ENDPOINT, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ids, extraFiles, zipName })
  });

  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || `No se pudo descargar el ZIP de facturas (HTTP ${res.status}).`);
  }

  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const match = cd.match(/filename="?([^";]+)"?/i);
  const filename = match ? match[1] : `facturas-prueba-la-libelula-${new Date().toISOString().slice(0, 10)}.zip`;
  return { blob, filename };
}

export async function fetchBookingPaymentsApi(bookingId) {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `${INVOICING_PAYMENTS_ENDPOINT}&bookingId=${encodeURIComponent(bookingId)}`,
    {
      method: 'GET',
      headers
    }
  );

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudieron cargar los cobros de la reserva (HTTP ${res.status}).`);
  }
  return Array.isArray(payload.payments) ? payload.payments : [];
}

export async function recordPaymentApi(paymentPayload) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_PAYMENTS_ENDPOINT, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(paymentPayload)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `No se pudo registrar el cobro (HTTP ${res.status}).`);
  }
  return payload.payment;
}

export async function reversePaymentApi(paymentId, notes = '') {
  return recordPaymentApi({
    action: 'reverse',
    reversesPaymentId: paymentId,
    notes
  });
}

export async function setBookingClassificationApi(classificationPayload) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_BOOKING_CLASSIFICATION_ENDPOINT, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(classificationPayload)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    const err = new Error(
      payload?.error || `No se pudo actualizar la clasificación de la reserva (HTTP ${res.status}).`
    );
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}

export async function saveBookingCustomerApi(customerPayload) {
  const headers = await getAuthHeaders();
  const res = await fetch(INVOICING_BOOKING_CUSTOMER_ENDPOINT, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(customerPayload)
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    const err = new Error(
      payload?.error || `No se pudieron guardar los datos fiscales del cliente (HTTP ${res.status}).`
    );
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}
