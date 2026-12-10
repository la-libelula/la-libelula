const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function cleanStr(val, maxLen = 240) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

export function sanitizeBookingCustomer(raw = {}) {
  return {
    name: cleanStr(raw?.name, 200),
    taxId: cleanStr(raw?.taxId, 40),
    address: cleanStr(raw?.address, 240),
    postalCode: cleanStr(raw?.postalCode, 20),
    city: cleanStr(raw?.city, 120),
    province: cleanStr(raw?.province, 120),
    country: cleanStr(raw?.country, 80) || 'España',
    email: cleanStr(raw?.email, 180)
  };
}

export function hasAnyCustomerFiscalData(customer = {}) {
  const c = sanitizeBookingCustomer(customer);
  return Boolean(
    c.name || c.taxId || c.address || c.postalCode || c.city || c.province || c.email
  );
}

export function mapBookingCustomerRowToUi(row) {
  if (!row) return null;
  return {
    name: cleanStr(row.customer_name, 200),
    taxId: cleanStr(row.tax_id, 40),
    address: cleanStr(row.address_line, 240),
    postalCode: cleanStr(row.postal_code, 20),
    city: cleanStr(row.city, 120),
    province: cleanStr(row.province, 120),
    country: cleanStr(row.country, 80) || 'España',
    email: cleanStr(row.email, 180),
    updatedAt: row.updated_at || null
  };
}

/**
 * Guarda de forma independiente los datos fiscales del cliente asociados a una reserva
 * sin necesidad de crear un borrador (permite guardados parciales).
 * No modifica public.bookings ni documentos ya emitidos.
 */
export async function upsertBookingCustomer(supabase, payload, actorUserId = null, { silentIfMissingTable = false } = {}) {
  if (!payload || typeof payload !== 'object') {
    throw httpError(400, 'Solicitud de datos fiscales de cliente inválida.');
  }

  const bookingId = typeof payload.bookingId === 'string' ? payload.bookingId.trim() : '';
  if (!UUID_RE.test(bookingId)) {
    throw httpError(400, 'Identificador de reserva inválido.');
  }

  const { data: booking, error: bErr } = await supabase
    .from('bookings')
    .select('id')
    .eq('id', bookingId)
    .maybeSingle();

  if (bErr) throw new Error(`Error al validar la reserva: ${bErr.message}`);
  if (!booking) throw httpError(404, 'La reserva indicada no existe.');

  const c = sanitizeBookingCustomer(payload.customer || {});
  const nowIso = new Date().toISOString();

  const rowToSave = {
    booking_id: bookingId,
    customer_name: c.name,
    tax_id: c.taxId,
    address_line: c.address,
    postal_code: c.postalCode,
    city: c.city,
    province: c.province,
    country: c.country,
    email: c.email,
    updated_by: actorUserId || null,
    updated_at: nowIso
  };

  const { data: savedRow, error: saveErr } = await supabase
    .from('invoicing_booking_customers')
    .upsert(rowToSave, { onConflict: 'booking_id' })
    .select('*')
    .single();

  if (saveErr) {
    if (silentIfMissingTable && /invoicing_booking_customers/i.test(saveErr.message || '')) {
      return null;
    }
    if (/invoicing_booking_customers/i.test(saveErr.message || '')) {
      throw httpError(
        500,
        'Falta ejecutar el SQL incremental de MEJ-01 (f6_3_1_mejoras_datos_y_alojamiento_production.sql) para habilitar el guardado independiente de datos del cliente.'
      );
    }
    throw new Error(`No se pudieron guardar los datos fiscales del cliente: ${saveErr.message}`);
  }

  // Auditoría append-only sin PII (solo banderas de completitud)
  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'booking_customer',
    target_document_id: null,
    target_entity_id: bookingId,
    action: 'save_booking_customer',
    actor_user_id: actorUserId || null,
    before_state: null,
    after_state: {
      has_name: Boolean(c.name),
      has_tax_id: Boolean(c.taxId),
      has_address: Boolean(c.address),
      has_postal_code: Boolean(c.postalCode),
      has_city: Boolean(c.city),
      has_province: Boolean(c.province),
      has_email: Boolean(c.email)
    }
  });

  return {
    bookingId,
    customer: mapBookingCustomerRowToUi(savedRow)
  };
}
