-- ============================================================================
-- F5.2.A — Adecuación de reglas fiscales en STAGING
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Script idempotente y transaccional.
-- Conserva intactas las 5 facturas de prueba existentes y todos los cobros.
-- ============================================================================

BEGIN;

-- 1. Ampliar tratamiento fiscal para diferenciar explícitamente 'not_subject' (No sujeta)
--    de 'exempt' (Exenta) y 'taxable_zero' (Gravada al 0 %)
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.invoicing_documents'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~ 'tax_treatment'
  LOOP
    EXECUTE format('ALTER TABLE public.invoicing_documents DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.invoicing_document_lines'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~ 'tax_treatment'
  LOOP
    EXECUTE format('ALTER TABLE public.invoicing_document_lines DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE public.invoicing_documents
  ADD CONSTRAINT chk_invoicing_documents_tax_treatment_f52a
    CHECK (
      tax_treatment IN ('taxable', 'taxable_zero', 'exempt', 'not_subject')
      AND (
        tax_treatment = 'taxable'
        OR (vat_rate_bps = 0 AND vat_amount_cents = 0)
      )
    );

ALTER TABLE public.invoicing_document_lines
  ADD CONSTRAINT chk_invoicing_lines_tax_treatment_f52a
    CHECK (
      tax_treatment IN ('taxable', 'taxable_zero', 'exempt', 'not_subject')
      AND (
        tax_treatment = 'taxable'
        OR (vat_rate_bps = 0 AND vat_amount_cents = 0)
      )
    );

-- 2. Límite configurable de factura simplificada en perfil de emisor
--    400 € (40000 céntimos) por defecto; ampliable a 3.000 € (300000) solo tras confirmación de gestoría
ALTER TABLE public.invoicing_issuer_profiles
  ADD COLUMN IF NOT EXISTS simplified_limit_cents bigint NOT NULL DEFAULT 40000;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invoicing_issuer_profiles'::regclass
      AND conname = 'chk_invoicing_issuer_simplified_limit_f52a'
  ) THEN
    ALTER TABLE public.invoicing_issuer_profiles
      ADD CONSTRAINT chk_invoicing_issuer_simplified_limit_f52a
      CHECK (simplified_limit_cents IN (40000, 300000));
  END IF;
END
$$;

-- 3. Reforzar función atómica de emisión ordinaria (invoicing_issue_test_invoice):
--    - No permite fechas de expedición futuras (> CURRENT_DATE).
--    - Impide fechas de expedición anteriores a la última factura de la misma serie.
CREATE OR REPLACE FUNCTION public.invoicing_issue_test_invoice(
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
  p_source_payment_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_doc public.invoicing_documents%ROWTYPE;
  v_payment public.invoicing_payments%ROWTYPE;
  v_existing_issued_id uuid;
  v_effective_issue_date date;
  v_last_series_date date;
  v_fiscal_year integer;
  v_house_prefix varchar(16);
  v_series_prefix varchar(24);
  v_next_seq integer;
  v_doc_number varchar(48);
  v_now timestamptz := now();
  v_is_admin boolean;
  v_before_meta jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  v_effective_issue_date := COALESCE(p_issue_date, CURRENT_DATE);
  IF v_effective_issue_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'ISSUE_DATE_IN_FUTURE';
  END IF;

  IF p_house_id NOT IN ('gredos', 'valles') THEN
    RAISE EXCEPTION 'Alojamiento no válido.';
  END IF;
  IF p_document_kind NOT IN ('full', 'advance', 'final') THEN
    RAISE EXCEPTION 'Tipo de documento no soportado para emisión ordinaria de prueba.';
  END IF;
  IF p_total_cents <= 0 OR p_tax_base_cents < 0 OR p_vat_amount_cents < 0 THEN
    RAISE EXCEPTION 'Los importes fiscales deben ser positivos.';
  END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents THEN
    RAISE EXCEPTION 'Descuadre fiscal en transacción: base + IVA <> total.';
  END IF;
  IF p_concept IS NULL OR length(trim(p_concept)) < 3 THEN
    RAISE EXCEPTION 'El concepto de la factura es obligatorio.';
  END IF;

  IF p_document_kind = 'advance' AND p_source_payment_id IS NOT NULL THEN
    SELECT * INTO v_payment
    FROM public.invoicing_payments
    WHERE id = p_source_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
    END IF;
    IF p_booking_id IS NOT NULL AND v_payment.source_booking_id <> p_booking_id THEN
      RAISE EXCEPTION 'PAYMENT_BOOKING_MISMATCH';
    END IF;
    IF v_payment.movement_type <> 'payment' OR v_payment.payment_scope <> 'gross_customer' THEN
      RAISE EXCEPTION 'PAYMENT_NOT_ELIGIBLE';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.invoicing_payments WHERE reverses_payment_id = p_source_payment_id
    ) THEN
      RAISE EXCEPTION 'PAYMENT_REVERSED';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.invoicing_documents
      WHERE source_payment_id = p_source_payment_id
        AND status = 'simulated_issued'
    ) THEN
      RAISE EXCEPTION 'PAYMENT_ALREADY_INVOICED';
    END IF;
  END IF;

  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_doc
    FROM public.invoicing_documents
    WHERE id = p_draft_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'DRAFT_NOT_FOUND';
    END IF;
    IF v_doc.status <> 'draft' THEN
      RAISE EXCEPTION 'ALREADY_ISSUED';
    END IF;
  END IF;

  IF p_booking_id IS NOT NULL AND p_document_kind IN ('full', 'final') THEN
    SELECT id INTO v_existing_issued_id
    FROM public.invoicing_documents
    WHERE source_booking_id = p_booking_id
      AND status = 'simulated_issued'
      AND document_kind IN ('full', 'final')
    LIMIT 1;

    IF v_existing_issued_id IS NOT NULL THEN
      RAISE EXCEPTION 'DUPLICATE_BOOKING_INVOICE';
    END IF;
  END IF;

  SELECT COALESCE(NULLIF(trim(series_prefix), ''), CASE WHEN p_house_id = 'valles' THEN 'VA' ELSE 'GR' END)
    INTO v_house_prefix
  FROM public.invoicing_house_profiles
  WHERE house_id = p_house_id
  LIMIT 1;

  IF v_house_prefix IS NULL THEN
    v_house_prefix := CASE WHEN p_house_id = 'valles' THEN 'VA' ELSE 'GR' END;
  END IF;

  v_fiscal_year := EXTRACT(YEAR FROM v_effective_issue_date)::integer;
  v_series_prefix := CASE
    WHEN upper(v_house_prefix) LIKE 'SIM-%' THEN upper(v_house_prefix)
    ELSE 'SIM-' || upper(v_house_prefix)
  END;

  -- Bloquear secuencia de la serie y comprobar coherencia cronológica (art. 6 y 11 RD 1619/2012)
  INSERT INTO public.invoicing_sim_sequences (house_id, fiscal_year, series_type, series_prefix, last_number, updated_at)
  VALUES (p_house_id, v_fiscal_year, 'standard', v_series_prefix, 0, v_now)
  ON CONFLICT (house_id, fiscal_year, series_type) DO NOTHING;

  PERFORM 1
  FROM public.invoicing_sim_sequences
  WHERE house_id = p_house_id
    AND fiscal_year = v_fiscal_year
    AND series_type = 'standard'
  FOR UPDATE;

  SELECT MAX(issued_at_date) INTO v_last_series_date
  FROM public.invoicing_documents
  WHERE house_id = p_house_id
    AND status = 'simulated_issued'
    AND document_kind <> 'rectifying'
    AND EXTRACT(YEAR FROM issued_at_date)::integer = v_fiscal_year;

  IF v_last_series_date IS NOT NULL AND v_effective_issue_date < v_last_series_date THEN
    RAISE EXCEPTION 'ISSUE_DATE_BEFORE_LAST_IN_SERIES:%', v_last_series_date;
  END IF;

  UPDATE public.invoicing_sim_sequences
  SET
    series_prefix = v_series_prefix,
    last_number = last_number + 1,
    updated_at = v_now
  WHERE house_id = p_house_id
    AND fiscal_year = v_fiscal_year
    AND series_type = 'standard'
  RETURNING last_number INTO v_next_seq;

  v_doc_number := format('%s-%s-%s', v_series_prefix, v_fiscal_year, lpad(v_next_seq::text, 4, '0'));

  IF v_doc.id IS NOT NULL THEN
    v_before_meta := jsonb_build_object(
      'id', v_doc.id,
      'status', v_doc.status,
      'document_kind', v_doc.document_kind,
      'total_cents', v_doc.total_cents,
      'version', v_doc.version
    );

    DELETE FROM public.invoicing_document_lines WHERE document_id = v_doc.id;
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );

    UPDATE public.invoicing_documents
    SET
      environment_mode = 'staging_simulation',
      status = 'simulated_issued',
      document_number = v_doc_number,
      document_kind = p_document_kind,
      source_payment_id = CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
      proposed_issue_date = v_effective_issue_date,
      issued_at_date = v_effective_issue_date,
      operation_date = p_operation_date,
      tax_treatment = p_tax_treatment,
      vat_rate_bps = p_vat_rate_bps,
      exempt_reason = p_exempt_reason,
      tax_base_cents = p_tax_base_cents,
      vat_amount_cents = p_vat_amount_cents,
      total_cents = p_total_cents,
      previously_invoiced_advance_cents = COALESCE(p_previously_invoiced_advance_cents, 0),
      is_complete = true,
      issuer_snapshot = p_issuer_snapshot,
      customer_snapshot = p_customer_snapshot,
      stay_snapshot = p_stay_snapshot,
      issued_by = p_actor_user_id,
      pdf_status = 'pending',
      pdf_error = NULL,
      version = v_doc.version + 1,
      updated_at = v_now
    WHERE id = v_doc.id
    RETURNING * INTO v_doc;
  ELSE
    INSERT INTO public.invoicing_documents (
      environment_mode, status, document_number, document_kind, origin_type,
      source_booking_id, booking_id, source_payment_id, house_id, proposed_issue_date, issued_at_date,
      operation_date, tax_treatment, vat_rate_bps, exempt_reason,
      tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
      currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
      version, created_by, created_at, updated_at
    ) VALUES (
      'staging_draft', 'draft', NULL, p_document_kind,
      CASE WHEN p_booking_id IS NOT NULL THEN 'booking' ELSE 'manual' END,
      p_booking_id, p_booking_id,
      CASE WHEN p_document_kind = 'advance' THEN p_source_payment_id ELSE NULL END,
      p_house_id, v_effective_issue_date, NULL,
      p_operation_date, p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
      p_tax_base_cents, p_vat_amount_cents, p_total_cents, COALESCE(p_previously_invoiced_advance_cents, 0),
      'EUR', true, p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
      1, p_actor_user_id, v_now, v_now
    )
    RETURNING * INTO v_doc;

    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );

    UPDATE public.invoicing_documents
    SET
      environment_mode = 'staging_simulation',
      status = 'simulated_issued',
      document_number = v_doc_number,
      issued_at_date = v_effective_issue_date,
      issued_by = p_actor_user_id,
      pdf_status = 'pending',
      pdf_error = NULL,
      version = 2,
      updated_at = v_now
    WHERE id = v_doc.id
    RETURNING * INTO v_doc;
  END IF;

  INSERT INTO public.invoicing_audit_log (
    entity_type, target_document_id, target_entity_id, action,
    actor_user_id, before_state, after_state
  ) VALUES (
    'document_test_invoice',
    v_doc.id,
    v_doc.id,
    'issue_test_invoice',
    p_actor_user_id,
    v_before_meta,
    jsonb_build_object(
      'id', v_doc.id,
      'status', v_doc.status,
      'document_number', v_doc.document_number,
      'document_kind', v_doc.document_kind,
      'house_id', v_doc.house_id,
      'source_booking_id', v_doc.source_booking_id,
      'source_payment_id', v_doc.source_payment_id,
      'issued_at_date', v_doc.issued_at_date,
      'tax_treatment', v_doc.tax_treatment,
      'vat_rate_bps', v_doc.vat_rate_bps,
      'tax_base_cents', v_doc.tax_base_cents,
      'vat_amount_cents', v_doc.vat_amount_cents,
      'total_cents', v_doc.total_cents,
      'version', v_doc.version
    )
  );

  RETURN to_jsonb(v_doc);
END;
$$;

-- 4. Reforzar función atómica de emisión rectificativa (invoicing_issue_rectifying_invoice):
--    - No permite fechas futuras (> CURRENT_DATE).
--    - Impide fechas anteriores a la última rectificativa de la misma serie.
CREATE OR REPLACE FUNCTION public.invoicing_issue_rectifying_invoice(
  p_actor_user_id uuid,
  p_draft_id uuid,
  p_rectified_document_id uuid,
  p_rectification_mode varchar,
  p_rectification_type varchar,
  p_rectification_reason text,
  p_issue_date date,
  p_operation_date date,
  p_tax_treatment varchar,
  p_vat_rate_bps integer,
  p_exempt_reason text,
  p_tax_base_cents bigint,
  p_vat_amount_cents bigint,
  p_total_cents bigint,
  p_issuer_snapshot jsonb,
  p_customer_snapshot jsonb,
  p_stay_snapshot jsonb,
  p_concept text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_orig public.invoicing_documents%ROWTYPE;
  v_doc public.invoicing_documents%ROWTYPE;
  v_effective_issue_date date;
  v_last_series_date date;
  v_accumulated_delta bigint;
  v_effective_balance bigint;
  v_fiscal_year integer;
  v_house_prefix varchar(16);
  v_series_prefix varchar(24);
  v_next_seq integer;
  v_doc_number varchar(48);
  v_now timestamptz := now();
  v_is_admin boolean;
  v_before_meta jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  v_effective_issue_date := COALESCE(p_issue_date, CURRENT_DATE);
  IF v_effective_issue_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'ISSUE_DATE_IN_FUTURE';
  END IF;

  IF p_rectified_document_id IS NULL THEN
    RAISE EXCEPTION 'ORIGINAL_DOCUMENT_REQUIRED';
  END IF;
  IF p_rectification_mode NOT IN ('differences', 'substitution') THEN
    RAISE EXCEPTION 'Modalidad de rectificación no válida.';
  END IF;
  IF p_rectification_reason IS NULL OR length(trim(p_rectification_reason)) < 5 THEN
    RAISE EXCEPTION 'El motivo de rectificación es obligatorio (mínimo 5 caracteres).';
  END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents THEN
    RAISE EXCEPTION 'Descuadre fiscal en rectificativa: base + IVA <> total.';
  END IF;
  IF p_concept IS NULL OR length(trim(p_concept)) < 3 THEN
    RAISE EXCEPTION 'El concepto de la factura rectificativa es obligatorio.';
  END IF;

  SELECT * INTO v_orig
  FROM public.invoicing_documents
  WHERE id = p_rectified_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORIGINAL_NOT_FOUND';
  END IF;
  IF v_orig.status <> 'simulated_issued' THEN
    RAISE EXCEPTION 'ORIGINAL_NOT_CONFIRMED';
  END IF;
  IF v_orig.document_kind = 'rectifying' THEN
    RAISE EXCEPTION 'CANNOT_RECTIFY_RECTIFYING';
  END IF;

  SELECT COALESCE(SUM(total_cents), 0) INTO v_accumulated_delta
  FROM public.invoicing_documents
  WHERE rectified_document_id = v_orig.id
    AND status = 'simulated_issued';

  v_effective_balance := v_orig.total_cents + v_accumulated_delta;

  IF p_total_cents < 0 AND (v_effective_balance + p_total_cents) < 0 THEN
    RAISE EXCEPTION 'RECTIFICATION_EXCEEDS_BALANCE:%', v_effective_balance;
  END IF;

  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_doc
    FROM public.invoicing_documents
    WHERE id = p_draft_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'DRAFT_NOT_FOUND';
    END IF;
    IF v_doc.status <> 'draft' THEN
      RAISE EXCEPTION 'ALREADY_ISSUED';
    END IF;
  END IF;

  SELECT COALESCE(NULLIF(trim(series_prefix), ''), CASE WHEN v_orig.house_id = 'valles' THEN 'VA' ELSE 'GR' END)
    INTO v_house_prefix
  FROM public.invoicing_house_profiles
  WHERE house_id = v_orig.house_id
  LIMIT 1;

  IF v_house_prefix IS NULL THEN
    v_house_prefix := CASE WHEN v_orig.house_id = 'valles' THEN 'VA' ELSE 'GR' END;
  END IF;

  v_house_prefix := regexp_replace(upper(v_house_prefix), '^SIM-(R-)?', '');
  v_fiscal_year := EXTRACT(YEAR FROM v_effective_issue_date)::integer;
  v_series_prefix := 'SIM-R-' || v_house_prefix;

  -- Bloquear secuencia de rectificativas y verificar coherencia cronológica
  INSERT INTO public.invoicing_sim_sequences (house_id, fiscal_year, series_type, series_prefix, last_number, updated_at)
  VALUES (v_orig.house_id, v_fiscal_year, 'rectifying', v_series_prefix, 0, v_now)
  ON CONFLICT (house_id, fiscal_year, series_type) DO NOTHING;

  PERFORM 1
  FROM public.invoicing_sim_sequences
  WHERE house_id = v_orig.house_id
    AND fiscal_year = v_fiscal_year
    AND series_type = 'rectifying'
  FOR UPDATE;

  SELECT MAX(issued_at_date) INTO v_last_series_date
  FROM public.invoicing_documents
  WHERE house_id = v_orig.house_id
    AND status = 'simulated_issued'
    AND document_kind = 'rectifying'
    AND EXTRACT(YEAR FROM issued_at_date)::integer = v_fiscal_year;

  IF v_last_series_date IS NOT NULL AND v_effective_issue_date < v_last_series_date THEN
    RAISE EXCEPTION 'ISSUE_DATE_BEFORE_LAST_IN_SERIES:%', v_last_series_date;
  END IF;

  UPDATE public.invoicing_sim_sequences
  SET
    series_prefix = v_series_prefix,
    last_number = last_number + 1,
    updated_at = v_now
  WHERE house_id = v_orig.house_id
    AND fiscal_year = v_fiscal_year
    AND series_type = 'rectifying'
  RETURNING last_number INTO v_next_seq;

  v_doc_number := format('%s-%s-%s', v_series_prefix, v_fiscal_year, lpad(v_next_seq::text, 4, '0'));

  IF v_doc.id IS NOT NULL THEN
    v_before_meta := jsonb_build_object(
      'id', v_doc.id,
      'status', v_doc.status,
      'document_kind', v_doc.document_kind,
      'total_cents', v_doc.total_cents,
      'version', v_doc.version
    );

    DELETE FROM public.invoicing_document_lines WHERE document_id = v_doc.id;
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );

    UPDATE public.invoicing_documents
    SET
      environment_mode = 'staging_simulation',
      status = 'simulated_issued',
      document_number = v_doc_number,
      document_kind = 'rectifying',
      rectified_document_id = v_orig.id,
      rectified_document_number = v_orig.document_number,
      rectified_document_date = v_orig.issued_at_date,
      rectification_mode = p_rectification_mode,
      rectification_type = p_rectification_type,
      rectification_reason = trim(p_rectification_reason),
      proposed_issue_date = v_effective_issue_date,
      issued_at_date = v_effective_issue_date,
      operation_date = COALESCE(p_operation_date, v_orig.operation_date),
      tax_treatment = p_tax_treatment,
      vat_rate_bps = p_vat_rate_bps,
      exempt_reason = p_exempt_reason,
      tax_base_cents = p_tax_base_cents,
      vat_amount_cents = p_vat_amount_cents,
      total_cents = p_total_cents,
      is_complete = true,
      issuer_snapshot = p_issuer_snapshot,
      customer_snapshot = p_customer_snapshot,
      stay_snapshot = p_stay_snapshot,
      issued_by = p_actor_user_id,
      pdf_status = 'pending',
      pdf_error = NULL,
      version = v_doc.version + 1,
      updated_at = v_now
    WHERE id = v_doc.id
    RETURNING * INTO v_doc;
  ELSE
    INSERT INTO public.invoicing_documents (
      environment_mode, status, document_number, document_kind, origin_type,
      source_booking_id, booking_id, house_id, proposed_issue_date, issued_at_date,
      operation_date, tax_treatment, vat_rate_bps, exempt_reason,
      tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
      currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
      rectified_document_id, rectified_document_number, rectified_document_date,
      rectification_mode, rectification_type, rectification_reason,
      version, created_by, created_at, updated_at
    ) VALUES (
      'staging_draft', 'draft', NULL, 'rectifying', v_orig.origin_type,
      v_orig.source_booking_id, v_orig.booking_id, v_orig.house_id,
      v_effective_issue_date, NULL,
      COALESCE(p_operation_date, v_orig.operation_date),
      p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
      p_tax_base_cents, p_vat_amount_cents, p_total_cents, 0,
      'EUR', true, p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
      v_orig.id, v_orig.document_number, v_orig.issued_at_date,
      p_rectification_mode, p_rectification_type, trim(p_rectification_reason),
      1, p_actor_user_id, v_now, v_now
    )
    RETURNING * INTO v_doc;

    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );

    UPDATE public.invoicing_documents
    SET
      environment_mode = 'staging_simulation',
      status = 'simulated_issued',
      document_number = v_doc_number,
      issued_at_date = v_effective_issue_date,
      issued_by = p_actor_user_id,
      pdf_status = 'pending',
      pdf_error = NULL,
      version = 2,
      updated_at = v_now
    WHERE id = v_doc.id
    RETURNING * INTO v_doc;
  END IF;

  INSERT INTO public.invoicing_audit_log (
    entity_type, target_document_id, target_entity_id, action,
    actor_user_id, before_state, after_state
  ) VALUES (
    'document_rectifying_invoice',
    v_doc.id,
    v_doc.id,
    'issue_rectifying_invoice',
    p_actor_user_id,
    v_before_meta,
    jsonb_build_object(
      'id', v_doc.id,
      'status', v_doc.status,
      'document_number', v_doc.document_number,
      'document_kind', v_doc.document_kind,
      'house_id', v_doc.house_id,
      'rectified_document_id', v_orig.id,
      'rectified_document_number', v_orig.document_number,
      'rectification_mode', v_doc.rectification_mode,
      'rectification_type', v_doc.rectification_type,
      'tax_base_cents', v_doc.tax_base_cents,
      'vat_amount_cents', v_doc.vat_amount_cents,
      'total_cents', v_doc.total_cents,
      'effective_balance_after_cents', v_effective_balance + v_doc.total_cents,
      'version', v_doc.version
    )
  );

  RETURN to_jsonb(v_doc);
END;
$$;

COMMIT;
