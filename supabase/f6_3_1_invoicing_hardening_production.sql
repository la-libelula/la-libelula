-- =============================================================================
-- F6.3.1 — Migración incremental de endurecimiento fiscal y fecha de inicio
-- Proyecto objetivo: PRODUCCIÓN (bclwefmdnjtrqitokmey)
-- Script idempotente y transaccional. NO vuelve a ejecutar la migración completa.
-- Conserva intactos:
--   - Perfil fiscal real del emisor ya guardado (invoicing_issuer_profiles).
--   - Perfiles de alojamiento (Gredos y Valles).
--   - Las 4 series fiscales definitivas INACTIVAS (is_active = false, last_number = 0).
--   - Todas las reservas reales (public.bookings) y administradores.
-- =============================================================================

BEGIN;

-- 1. Fecha de inicio de facturación (por defecto 01/12/2026) en el perfil del emisor
ALTER TABLE public.invoicing_issuer_profiles
  ADD COLUMN IF NOT EXISTS billing_start_date date NOT NULL DEFAULT DATE '2026-12-01';

-- 2. Inmutabilidad estricta de documentos confirmados (status = 'issued')
--    - Protege TODOS los campos fiscales sin excepciones.
--    - Limita ON DELETE SET NULL exclusivamente a booking_id -> NULL sin cambios simultáneos en otros campos.
--    - Protege el PDF original y TODOS sus metadatos una vez alcanzado pdf_status = 'ready'.
CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_document()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_pdf_fields text[] := ARRAY[
    'pdf_status',
    'pdf_storage_bucket',
    'pdf_storage_path',
    'pdf_generated_at',
    'pdf_error',
    'pdf_sha256',
    'updated_at'
  ];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'issued' THEN
      RAISE EXCEPTION 'Confirmed fiscal invoices cannot be deleted (document_id=%).', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'issued' THEN
    -- Excepción técnica 1: EXCLUSIVAMENTE ON DELETE SET NULL de bookings(id) -> booking_id = NULL,
    -- sin permitir cambios simultáneos en ningún otro campo de la fila.
    IF OLD.booking_id IS NOT NULL
       AND NEW.booking_id IS NULL
       AND (to_jsonb(NEW) - 'booking_id') = (to_jsonb(OLD) - 'booking_id')
    THEN
      RETURN NEW;
    END IF;

    -- Excepción técnica 2: actualización de metadatos de generación de PDF SOLO antes de 'ready'.
    -- Una vez que el PDF original está en 'ready', la fila completa (incluido PDF y SHA-256) es inmutable.
    IF OLD.pdf_status = 'ready' THEN
      RAISE EXCEPTION 'Confirmed fiscal invoice and its original PDF are strictly immutable once ready (document_id=%).', OLD.id;
    END IF;

    IF (to_jsonb(NEW) - v_pdf_fields) = (to_jsonb(OLD) - v_pdf_fields) THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Confirmed fiscal invoices are strictly immutable; only pre-ready PDF metadata can be updated (document_id=%).', OLD.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_document ON public.invoicing_documents;
CREATE TRIGGER trg_invoicing_guard_confirmed_document
  BEFORE UPDATE OR DELETE ON public.invoicing_documents
  FOR EACH ROW EXECUTE FUNCTION public.invoicing_guard_confirmed_document();

-- 3. Inmutabilidad estricta de líneas: bloquea mutaciones de documentos confirmados
--    y prohíbe reasignar una línea a otro document_id.
CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_lines()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_old_status varchar(24);
  v_new_status varchar(24);
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
    RAISE EXCEPTION 'Invoice line cannot be reassigned to another document (line_id=%).', OLD.id;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO v_old_status FROM public.invoicing_documents WHERE id = OLD.document_id;
    IF v_old_status = 'issued' THEN
      RAISE EXCEPTION 'Lines of confirmed fiscal invoices are immutable (document_id=%).', OLD.document_id;
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO v_new_status FROM public.invoicing_documents WHERE id = NEW.document_id;
    IF v_new_status = 'issued' THEN
      RAISE EXCEPTION 'Lines of confirmed fiscal invoices are immutable (document_id=%).', NEW.document_id;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_lines ON public.invoicing_document_lines;
CREATE TRIGGER trg_invoicing_guard_confirmed_lines
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoicing_document_lines
  FOR EACH ROW EXECUTE FUNCTION public.invoicing_guard_confirmed_lines();

-- 4. Inmutabilidad estricta de cobros: solo ON DELETE SET NULL en booking_id sin cambios en otros campos
CREATE OR REPLACE FUNCTION public.invoicing_guard_immutable_payments()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invoicing payments are immutable and cannot be deleted (payment_id=%).', OLD.id;
  END IF;

  IF OLD.booking_id IS NOT NULL
     AND NEW.booking_id IS NULL
     AND (to_jsonb(NEW) - 'booking_id') = (to_jsonb(OLD) - 'booking_id')
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invoicing payments are strictly immutable; use a reversal movement instead (payment_id=%).', OLD.id;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_immutable_payments ON public.invoicing_payments;
CREATE TRIGGER trg_invoicing_guard_immutable_payments
  BEFORE UPDATE OR DELETE ON public.invoicing_payments
  FOR EACH ROW EXECUTE FUNCTION public.invoicing_guard_immutable_payments();

-- 5. RPC de emisión fiscal real ordinaria con coherencia económica estricta de anticipos y finales
CREATE OR REPLACE FUNCTION public.invoicing_issue_fiscal_invoice(
  p_actor_user_id uuid,
  p_draft_id uuid,
  p_booking_id uuid,
  p_house_id varchar,
  p_document_kind varchar,
  p_issue_date date,
  p_operation_date date,
  p_tax_treatment varchar,
  p_vat_rate_bps integer,
  p_exempt_reason text,
  p_tax_base_cents bigint,
  p_vat_amount_cents bigint,
  p_total_cents bigint,
  p_previously_invoiced_advance_cents bigint,
  p_issuer_snapshot jsonb,
  p_customer_snapshot jsonb,
  p_stay_snapshot jsonb,
  p_concept text,
  p_source_payment_id uuid DEFAULT NULL,
  p_idempotency_key varchar DEFAULT NULL,
  p_request_hash char(64) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_idem public.invoicing_idempotency_keys%ROWTYPE;
  v_seq public.invoicing_fiscal_sequences%ROWTYPE;
  v_payment public.invoicing_payments%ROWTYPE;
  v_doc public.invoicing_documents%ROWTYPE;
  v_effective_issue_date date := COALESCE(p_issue_date, CURRENT_DATE);
  v_effective_operation_date date;
  v_last_series_date date;
  v_fiscal_year integer := EXTRACT(YEAR FROM v_effective_issue_date)::integer;
  v_next_seq integer;
  v_doc_number varchar(48);
  v_booking_total_cents bigint;
  v_booking_house_id varchar(16);
  v_has_final_invoice boolean := false;
  v_existing_adv_cents bigint := 0;
  v_is_complete boolean := (COALESCE(p_stay_snapshot->>'invoiceFormat', 'complete') <> 'simplified');
  v_is_admin boolean;
  v_now timestamptz := now();
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

  -- Serializar solicitudes concurrentes con la misma clave de idempotencia
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('invoicing_idem:' || trim(p_idempotency_key)));
    SELECT * INTO v_idem FROM public.invoicing_idempotency_keys WHERE idempotency_key = trim(p_idempotency_key);
    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
    END IF;
  END IF;

  IF p_house_id NOT IN ('gredos', 'valles') THEN
    RAISE EXCEPTION 'INVALID_HOUSE_ID';
  END IF;
  IF p_document_kind NOT IN ('full', 'advance', 'final') THEN
    RAISE EXCEPTION 'INVALID_DOCUMENT_KIND';
  END IF;
  IF v_effective_issue_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'ISSUE_DATE_IN_FUTURE';
  END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents OR p_total_cents <= 0 OR p_tax_base_cents < 0 OR p_vat_amount_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_FISCAL_AMOUNTS';
  END IF;
  IF p_concept IS NULL OR length(trim(p_concept)) < 3 THEN
    RAISE EXCEPTION 'CONCEPT_REQUIRED';
  END IF;

  -- Bloquear reserva y validar coherencia económica, anticipos netos (con rectificativas) y facturas previas
  IF p_booking_id IS NOT NULL THEN
    SELECT round(COALESCE(total_amount, 0) * 100)::bigint, house_id
    INTO v_booking_total_cents, v_booking_house_id
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BOOKING_NOT_FOUND';
    END IF;
    IF v_booking_house_id <> p_house_id THEN
      RAISE EXCEPTION 'BOOKING_HOUSE_MISMATCH';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id
        AND status = 'issued'
        AND document_kind IN ('full', 'final')
    ) INTO v_has_final_invoice;

    IF p_document_kind IN ('full', 'final') AND v_has_final_invoice THEN
      RAISE EXCEPTION 'DUPLICATE_BOOKING_INVOICE';
    END IF;

    -- Impedir anticipos posteriores a la facturación íntegra o final
    IF p_document_kind = 'advance' AND v_has_final_invoice THEN
      RAISE EXCEPTION 'BOOKING_ALREADY_FINALLY_INVOICED';
    END IF;

    -- Calcular anticipos efectivos facturados descontando sus rectificativas
    SELECT GREATEST(0, COALESCE(SUM(
      CASE
        WHEN d.document_kind = 'advance' THEN d.total_cents
        WHEN d.document_kind = 'rectifying' AND EXISTS (
          SELECT 1 FROM public.invoicing_documents a
          WHERE a.id = d.rectified_document_id
            AND a.document_kind = 'advance'
            AND a.status = 'issued'
        ) THEN d.total_cents
        ELSE 0
      END
    ), 0)) INTO v_existing_adv_cents
    FROM public.invoicing_documents d
    WHERE d.source_booking_id = p_booking_id
      AND d.status = 'issued';

    IF p_document_kind = 'full' AND v_existing_adv_cents > 0 THEN
      RAISE EXCEPTION 'ADVANCES_EXIST_USE_FINAL';
    END IF;

    IF p_document_kind = 'final' AND COALESCE(p_previously_invoiced_advance_cents, 0) <> v_existing_adv_cents THEN
      RAISE EXCEPTION 'PREVIOUS_ADVANCES_MISMATCH:%', v_existing_adv_cents;
    END IF;

    IF p_document_kind = 'advance' THEN
      IF COALESCE(v_booking_total_cents, 0) <= 0 THEN
        RAISE EXCEPTION 'BOOKING_ZERO_AMOUNT_NO_ADVANCE';
      END IF;
      IF (v_existing_adv_cents + p_total_cents) > v_booking_total_cents THEN
        RAISE EXCEPTION 'ADVANCE_EXCEEDS_BOOKING_BALANCE';
      END IF;
    END IF;
  END IF;

  -- Exigir cobro efectivo bruto vinculado a cada factura de anticipo y validar coherencia total
  v_effective_operation_date := COALESCE(p_operation_date, v_effective_issue_date);
  IF p_document_kind = 'advance' THEN
    IF p_source_payment_id IS NULL THEN
      RAISE EXCEPTION 'ADVANCE_PAYMENT_REQUIRED';
    END IF;

    SELECT * INTO v_payment
    FROM public.invoicing_payments
    WHERE id = p_source_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
    END IF;
    IF v_payment.movement_type <> 'payment' OR v_payment.payment_scope <> 'gross_customer' THEN
      RAISE EXCEPTION 'PAYMENT_NOT_ELIGIBLE';
    END IF;
    IF p_booking_id IS NULL OR v_payment.source_booking_id <> p_booking_id THEN
      RAISE EXCEPTION 'PAYMENT_BOOKING_MISMATCH';
    END IF;
    IF v_payment.house_id <> p_house_id THEN
      RAISE EXCEPTION 'PAYMENT_HOUSE_MISMATCH';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoicing_payments WHERE reverses_payment_id = v_payment.id) THEN
      RAISE EXCEPTION 'PAYMENT_REVERSED';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.invoicing_documents
      WHERE source_payment_id = v_payment.id AND status = 'issued'
    ) THEN
      RAISE EXCEPTION 'PAYMENT_ALREADY_INVOICED';
    END IF;
    IF p_total_cents <> v_payment.amount_cents THEN
      RAISE EXCEPTION 'ADVANCE_AMOUNT_MISMATCH_PAYMENT:%', v_payment.amount_cents;
    END IF;
    IF v_effective_issue_date < v_payment.payment_date THEN
      RAISE EXCEPTION 'ADVANCE_ISSUE_DATE_BEFORE_PAYMENT:%', v_payment.payment_date;
    END IF;
    IF p_operation_date IS NOT NULL AND p_operation_date <> v_payment.payment_date THEN
      RAISE EXCEPTION 'ADVANCE_OPERATION_DATE_MISMATCH:%', v_payment.payment_date;
    END IF;
    v_effective_operation_date := v_payment.payment_date;
  END IF;

  -- Bloquear serie fiscal definitiva y exigir is_active = true
  SELECT * INTO v_seq
  FROM public.invoicing_fiscal_sequences
  WHERE house_id = p_house_id AND series_type = 'standard' AND fiscal_year = v_fiscal_year
  FOR UPDATE;

  IF NOT FOUND OR v_seq.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FISCAL_SERIES_INACTIVE';
  END IF;

  SELECT max(issued_at_date) INTO v_last_series_date
  FROM public.invoicing_documents
  WHERE status = 'issued' AND house_id = p_house_id AND document_kind <> 'rectifying'
    AND EXTRACT(YEAR FROM issued_at_date)::integer = v_fiscal_year;

  IF v_last_series_date IS NOT NULL AND v_effective_issue_date < v_last_series_date THEN
    RAISE EXCEPTION 'ISSUE_DATE_BEFORE_LAST_IN_SERIES:%', v_last_series_date;
  END IF;

  v_next_seq := v_seq.last_number + 1;
  UPDATE public.invoicing_fiscal_sequences SET last_number = v_next_seq, updated_at = v_now WHERE id = v_seq.id;
  v_doc_number := format('%s-%s-%s', v_seq.series_code, v_fiscal_year, lpad(v_next_seq::text, 4, '0'));

  -- Paso 1: localizar borrador o insertar documento en estado 'draft'
  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_doc FROM public.invoicing_documents WHERE id = p_draft_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_NOT_FOUND'; END IF;
    IF v_doc.status <> 'draft' THEN RAISE EXCEPTION 'ALREADY_ISSUED'; END IF;
    DELETE FROM public.invoicing_document_lines WHERE document_id = v_doc.id;
  ELSE
    INSERT INTO public.invoicing_documents (
      environment_mode, status, document_number, document_kind, origin_type,
      source_booking_id, booking_id, source_payment_id, house_id, proposed_issue_date, issued_at_date,
      operation_date, tax_treatment, vat_rate_bps, exempt_reason,
      tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
      currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
      pdf_status, version, created_by, created_at, updated_at
    ) VALUES (
      'production_draft', 'draft', NULL, p_document_kind,
      CASE WHEN p_booking_id IS NOT NULL THEN 'booking' ELSE 'manual' END,
      p_booking_id, p_booking_id,
      CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
      p_house_id, v_effective_issue_date, NULL,
      v_effective_operation_date, p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
      p_tax_base_cents, p_vat_amount_cents, p_total_cents, COALESCE(p_previously_invoiced_advance_cents, 0),
      'EUR', v_is_complete, p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
      'not_generated', 1, p_actor_user_id, v_now, v_now
    ) RETURNING * INTO v_doc;
  END IF;

  -- Paso 2: insertar línea mientras el documento está en 'draft'
  INSERT INTO public.invoicing_document_lines (
    document_id, line_order, concept, quantity, unit_price_cents,
    tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
  ) VALUES (
    v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
    p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
  );

  -- Paso 3: confirmar el documento a status = 'issued' dentro de la misma transacción atómica
  UPDATE public.invoicing_documents
  SET
    environment_mode = 'production_fiscal',
    status = 'issued',
    document_number = v_doc_number,
    document_kind = p_document_kind,
    source_booking_id = p_booking_id,
    booking_id = p_booking_id,
    source_payment_id = CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
    house_id = p_house_id,
    proposed_issue_date = v_effective_issue_date,
    issued_at_date = v_effective_issue_date,
    operation_date = v_effective_operation_date,
    tax_treatment = p_tax_treatment,
    vat_rate_bps = p_vat_rate_bps,
    exempt_reason = p_exempt_reason,
    tax_base_cents = p_tax_base_cents,
    vat_amount_cents = p_vat_amount_cents,
    total_cents = p_total_cents,
    previously_invoiced_advance_cents = COALESCE(p_previously_invoiced_advance_cents, 0),
    is_complete = v_is_complete,
    issuer_snapshot = p_issuer_snapshot,
    customer_snapshot = p_customer_snapshot,
    stay_snapshot = p_stay_snapshot,
    pdf_status = 'pending',
    pdf_error = NULL,
    version = v_doc.version + 1,
    updated_at = v_now
  WHERE id = v_doc.id
  RETURNING * INTO v_doc;

  INSERT INTO public.invoicing_audit_log (entity_type, target_document_id, target_entity_id, action, actor_user_id, after_state)
  VALUES ('fiscal_invoice', v_doc.id, v_doc.id, 'issue_fiscal_invoice', p_actor_user_id,
    jsonb_build_object(
      'document_number', v_doc.document_number,
      'document_kind', v_doc.document_kind,
      'total_cents', v_doc.total_cents,
      'source_payment_id', v_doc.source_payment_id,
      'previously_invoiced_advance_cents', v_doc.previously_invoiced_advance_cents,
      'is_complete', v_doc.is_complete
    ));

  v_result := to_jsonb(v_doc);
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (idempotency_key, operation, actor_user_id, request_hash, response_payload)
    VALUES (trim(p_idempotency_key), 'issue_fiscal_invoice', p_actor_user_id, p_request_hash, v_result);
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) TO service_role;

COMMIT;
