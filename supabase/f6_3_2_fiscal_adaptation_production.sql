-- =============================================================================
-- F6.3.2 — Adaptación fiscal definitiva (FAQs AEAT 17/12/2026)
-- Proyecto objetivo: PRODUCCIÓN (bclwefmdnjtrqitokmey)
-- Script incremental, idempotente y transaccional.
-- Conserva intactos:
--   - Perfil fiscal real del emisor (titular, NIF, domicilio, fecha de inicio).
--   - Datos fiscales de clientes, borradores, cobros y clasificaciones existentes.
--   - Perfiles de alojamiento (Gredos y Valles) y sus direcciones.
--   - Las 4 series fiscales definitivas INACTIVAS (is_active = false, last_number = 0).
--   - Todas las reservas reales (public.bookings) y administradores.
-- =============================================================================

BEGIN;

-- 1. Ampliar límite predeterminado de factura simplificada a 3.000 € IVA incluido
--    y persistir el formato predeterminado ('simplified' por defecto).
ALTER TABLE public.invoicing_issuer_profiles
  ADD COLUMN IF NOT EXISTS default_invoice_format varchar(16) NOT NULL DEFAULT 'simplified';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_invoicing_issuer_default_format'
      AND conrelid = 'public.invoicing_issuer_profiles'::regclass
  ) THEN
    ALTER TABLE public.invoicing_issuer_profiles
      ADD CONSTRAINT chk_invoicing_issuer_default_format
      CHECK (default_invoice_format IN ('simplified', 'complete'));
  END IF;
END $$;

ALTER TABLE public.invoicing_issuer_profiles
  ALTER COLUMN simplified_limit_cents SET DEFAULT 300000;

UPDATE public.invoicing_issuer_profiles
SET
  simplified_limit_cents = 300000,
  default_invoice_format = 'simplified',
  updated_at = now()
WHERE is_active = true
  AND simplified_limit_cents = 40000;

-- 2. Actualizar invoicing_rpc_save_draft para soportar líneas fiscales mixtas (p_lines jsonb DEFAULT NULL)
--    Se elimina la firma previa de 29 parámetros dentro de la transacción para evitar ambigüedad de sobrecarga.
DROP FUNCTION IF EXISTS public.invoicing_rpc_save_draft(
  uuid, uuid, integer, varchar, char, uuid, uuid, varchar, varchar, date, date,
  varchar, integer, text, bigint, bigint, bigint, bigint, boolean, jsonb, jsonb, jsonb, text,
  uuid, varchar, date, varchar, varchar, text
);

CREATE OR REPLACE FUNCTION public.invoicing_rpc_save_draft(
  p_actor_user_id uuid,
  p_draft_id uuid,
  p_expected_version integer,
  p_idempotency_key varchar,
  p_request_hash char(64),
  p_booking_id uuid,
  p_source_payment_id uuid,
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
  p_is_complete boolean,
  p_issuer_snapshot jsonb,
  p_customer_snapshot jsonb,
  p_stay_snapshot jsonb,
  p_concept text,
  p_rectified_document_id uuid DEFAULT NULL,
  p_rectified_document_number varchar DEFAULT NULL,
  p_rectified_document_date date DEFAULT NULL,
  p_rectification_mode varchar DEFAULT NULL,
  p_rectification_type varchar DEFAULT NULL,
  p_rectification_reason text DEFAULT NULL,
  p_lines jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_idem public.invoicing_idempotency_keys%ROWTYPE;
  v_existing public.invoicing_documents%ROWTYPE;
  v_doc public.invoicing_documents%ROWTYPE;
  v_lines_json jsonb;
  v_sum_base bigint;
  v_sum_vat bigint;
  v_sum_total bigint;
  v_has_multi_lines boolean := (
    p_lines IS NOT NULL
    AND jsonb_typeof(p_lines) = 'array'
    AND jsonb_array_length(p_lines) > 0
  );
  v_is_admin boolean;
  v_now timestamptz := now();
  v_created boolean := false;
  v_before_meta jsonb := NULL;
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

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

  IF p_house_id NOT IN ('gredos', 'valles') THEN RAISE EXCEPTION 'Alojamiento no válido.'; END IF;
  IF p_document_kind NOT IN ('full', 'advance', 'final', 'rectifying') THEN RAISE EXCEPTION 'Tipo de borrador no válido.'; END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents THEN RAISE EXCEPTION 'Descuadre fiscal en borrador.'; END IF;
  IF p_concept IS NULL OR length(trim(p_concept)) < 3 THEN RAISE EXCEPTION 'El concepto del borrador es obligatorio.'; END IF;

  IF v_has_multi_lines THEN
    SELECT
      COALESCE(SUM((elem->>'tax_base_cents')::bigint), 0),
      COALESCE(SUM((elem->>'vat_amount_cents')::bigint), 0),
      COALESCE(SUM((elem->>'total_cents')::bigint), 0)
    INTO v_sum_base, v_sum_vat, v_sum_total
    FROM jsonb_array_elements(p_lines) AS elem;

    IF v_sum_base <> p_tax_base_cents OR v_sum_vat <> p_vat_amount_cents OR v_sum_total <> p_total_cents THEN
      RAISE EXCEPTION 'MIXED_LINES_TOTALS_MISMATCH';
    END IF;
  END IF;

  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.invoicing_documents WHERE id = p_draft_id FOR UPDATE;
    IF FOUND AND v_existing.status <> 'draft' THEN RAISE EXCEPTION 'ALREADY_ISSUED'; END IF;
  END IF;

  IF v_existing.id IS NULL AND p_booking_id IS NOT NULL THEN
    IF p_document_kind IN ('full', 'final') THEN
      SELECT * INTO v_existing FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id AND status = 'draft' AND document_kind IN ('full', 'final')
      ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
    ELSIF p_document_kind = 'advance' AND p_source_payment_id IS NOT NULL THEN
      SELECT * INTO v_existing FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id AND source_payment_id = p_source_payment_id
        AND status = 'draft' AND document_kind = 'advance'
      ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
    END IF;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
      RAISE EXCEPTION 'VERSION_CONFLICT:%', v_existing.version;
    END IF;
    v_before_meta := jsonb_build_object('id', v_existing.id, 'total_cents', v_existing.total_cents, 'version', v_existing.version);

    UPDATE public.invoicing_documents
    SET
      document_kind = p_document_kind,
      source_payment_id = CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
      proposed_issue_date = COALESCE(p_issue_date, CURRENT_DATE),
      operation_date = p_operation_date,
      tax_treatment = p_tax_treatment,
      vat_rate_bps = p_vat_rate_bps,
      exempt_reason = p_exempt_reason,
      tax_base_cents = p_tax_base_cents,
      vat_amount_cents = p_vat_amount_cents,
      total_cents = p_total_cents,
      previously_invoiced_advance_cents = COALESCE(p_previously_invoiced_advance_cents, 0),
      is_complete = COALESCE(p_is_complete, false),
      issuer_snapshot = p_issuer_snapshot,
      customer_snapshot = p_customer_snapshot,
      stay_snapshot = p_stay_snapshot,
      rectified_document_id = p_rectified_document_id,
      rectified_document_number = p_rectified_document_number,
      rectified_document_date = p_rectified_document_date,
      rectification_mode = p_rectification_mode,
      rectification_type = p_rectification_type,
      rectification_reason = p_rectification_reason,
      version = v_existing.version + 1,
      updated_at = v_now
    WHERE id = v_existing.id
    RETURNING * INTO v_doc;

    DELETE FROM public.invoicing_document_lines WHERE document_id = v_doc.id;
  ELSE
    v_created := true;
    INSERT INTO public.invoicing_documents (
      environment_mode, status, document_number, document_kind, origin_type,
      source_booking_id, booking_id, source_payment_id, house_id, proposed_issue_date, issued_at_date,
      operation_date, tax_treatment, vat_rate_bps, exempt_reason,
      tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
      currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
      rectified_document_id, rectified_document_number, rectified_document_date,
      rectification_mode, rectification_type, rectification_reason,
      version, created_by, created_at, updated_at
    ) VALUES (
      'production_draft', 'draft', NULL, p_document_kind,
      CASE WHEN p_booking_id IS NOT NULL THEN 'booking' ELSE 'manual' END,
      p_booking_id, p_booking_id,
      CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
      p_house_id, COALESCE(p_issue_date, CURRENT_DATE), NULL,
      p_operation_date, p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
      p_tax_base_cents, p_vat_amount_cents, p_total_cents, COALESCE(p_previously_invoiced_advance_cents, 0),
      'EUR', COALESCE(p_is_complete, false), p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
      p_rectified_document_id, p_rectified_document_number, p_rectified_document_date,
      p_rectification_mode, p_rectification_type, p_rectification_reason,
      1, p_actor_user_id, v_now, v_now
    ) RETURNING * INTO v_doc;
  END IF;

  IF v_has_multi_lines THEN
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    )
    SELECT
      v_doc.id,
      COALESCE((elem->>'line_order')::integer, ord::integer),
      trim(COALESCE(elem->>'concept', p_concept)),
      COALESCE((elem->>'quantity')::numeric, 1),
      (elem->>'unit_price_cents')::bigint,
      COALESCE(elem->>'tax_treatment', p_tax_treatment),
      COALESCE((elem->>'vat_rate_bps')::integer, 0),
      (elem->>'tax_base_cents')::bigint,
      (elem->>'vat_amount_cents')::bigint,
      (elem->>'total_cents')::bigint
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(elem, ord);
  ELSE
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.line_order), '[]'::jsonb)
  INTO v_lines_json
  FROM public.invoicing_document_lines l
  WHERE l.document_id = v_doc.id;

  INSERT INTO public.invoicing_audit_log (
    entity_type, target_document_id, target_entity_id, action, actor_user_id, before_state, after_state
  ) VALUES (
    'document_draft', v_doc.id, v_doc.id,
    CASE WHEN v_created THEN 'create_draft' ELSE 'update_draft' END,
    p_actor_user_id, v_before_meta,
    jsonb_build_object('id', v_doc.id, 'total_cents', v_doc.total_cents, 'version', v_doc.version, 'lines_count', jsonb_array_length(v_lines_json))
  );

  v_result := jsonb_build_object('doc', to_jsonb(v_doc), 'lines', v_lines_json, 'created', v_created);

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (idempotency_key, operation, actor_user_id, request_hash, response_payload)
    VALUES (trim(p_idempotency_key), 'save_draft', p_actor_user_id, p_request_hash, v_result);
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoicing_rpc_save_draft(
  uuid, uuid, integer, varchar, char, uuid, uuid, varchar, varchar, date, date,
  varchar, integer, text, bigint, bigint, bigint, bigint, boolean, jsonb, jsonb, jsonb, text,
  uuid, varchar, date, varchar, varchar, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoicing_rpc_save_draft(
  uuid, uuid, integer, varchar, char, uuid, uuid, varchar, varchar, date, date,
  varchar, integer, text, bigint, bigint, bigint, bigint, boolean, jsonb, jsonb, jsonb, text,
  uuid, varchar, date, varchar, varchar, text, jsonb
) TO service_role;

-- 3. Actualizar invoicing_issue_fiscal_invoice para soportar facturas con distintos tratamientos fiscales (p_lines jsonb DEFAULT NULL)
DROP FUNCTION IF EXISTS public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
);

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
  p_request_hash char(64) DEFAULT NULL,
  p_lines jsonb DEFAULT NULL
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
  v_is_complete boolean := (COALESCE(p_stay_snapshot->>'invoiceFormat', 'simplified') <> 'simplified');
  v_has_multi_lines boolean := (
    p_lines IS NOT NULL
    AND jsonb_typeof(p_lines) = 'array'
    AND jsonb_array_length(p_lines) > 0
  );
  v_sum_base bigint;
  v_sum_vat bigint;
  v_sum_total bigint;
  v_is_admin boolean;
  v_now timestamptz := now();
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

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

  IF v_has_multi_lines THEN
    SELECT
      COALESCE(SUM((elem->>'tax_base_cents')::bigint), 0),
      COALESCE(SUM((elem->>'vat_amount_cents')::bigint), 0),
      COALESCE(SUM((elem->>'total_cents')::bigint), 0)
    INTO v_sum_base, v_sum_vat, v_sum_total
    FROM jsonb_array_elements(p_lines) AS elem;

    IF v_sum_base <> p_tax_base_cents OR v_sum_vat <> p_vat_amount_cents OR v_sum_total <> p_total_cents THEN
      RAISE EXCEPTION 'MIXED_LINES_TOTALS_MISMATCH';
    END IF;
  END IF;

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

    IF p_document_kind = 'advance' AND v_has_final_invoice THEN
      RAISE EXCEPTION 'BOOKING_ALREADY_FINALLY_INVOICED';
    END IF;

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

  -- Paso 2: insertar línea(s) mientras el documento está en 'draft'
  IF v_has_multi_lines THEN
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    )
    SELECT
      v_doc.id,
      COALESCE((elem->>'line_order')::integer, ord::integer),
      trim(COALESCE(elem->>'concept', p_concept)),
      COALESCE((elem->>'quantity')::numeric, 1),
      (elem->>'unit_price_cents')::bigint,
      COALESCE(elem->>'tax_treatment', p_tax_treatment),
      COALESCE((elem->>'vat_rate_bps')::integer, 0),
      (elem->>'tax_base_cents')::bigint,
      (elem->>'vat_amount_cents')::bigint,
      (elem->>'total_cents')::bigint
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(elem, ord);
  ELSE
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );
  END IF;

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
      'is_complete', v_doc.is_complete,
      'is_mixed', v_has_multi_lines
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
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char, jsonb
) TO service_role;

COMMIT;
