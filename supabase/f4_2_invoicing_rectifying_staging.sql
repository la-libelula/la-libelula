-- ============================================================================
-- F4.2 — Facturas rectificativas de prueba (STAGING)
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Script idempotente y transaccional. Conserva intacta SIM-GR-2026-0001.
-- ============================================================================

BEGIN;

-- 1. Columnas de referencia y motivo de rectificación en invoicing_documents
ALTER TABLE public.invoicing_documents
  ADD COLUMN IF NOT EXISTS rectified_document_id uuid NULL REFERENCES public.invoicing_documents(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS rectified_document_number varchar(48) NULL,
  ADD COLUMN IF NOT EXISTS rectified_document_date date NULL,
  ADD COLUMN IF NOT EXISTS rectification_mode varchar(24) NULL,
  ADD COLUMN IF NOT EXISTS rectification_type varchar(32) NULL,
  ADD COLUMN IF NOT EXISTS rectification_reason text NULL;

CREATE INDEX IF NOT EXISTS idx_invoicing_documents_rectified_id
  ON public.invoicing_documents (rectified_document_id)
  WHERE rectified_document_id IS NOT NULL;

-- 2. Adaptar restricciones CHECK de importes en cabecera y líneas para permitir
--    importes negativos/cero coherentes en rectificativas (document_kind = 'rectifying')
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'public.invoicing_documents'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ~ 'tax_base_cents'
        OR pg_get_constraintdef(oid) ~ 'vat_amount_cents'
        OR pg_get_constraintdef(oid) ~ 'total_cents'
        OR pg_get_constraintdef(oid) ~ 'rectif'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.invoicing_documents DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'public.invoicing_document_lines'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ~ 'unit_price_cents'
        OR pg_get_constraintdef(oid) ~ 'tax_base_cents'
        OR pg_get_constraintdef(oid) ~ 'vat_amount_cents'
        OR pg_get_constraintdef(oid) ~ 'total_cents'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.invoicing_document_lines DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE public.invoicing_documents
  ADD CONSTRAINT chk_invoicing_documents_amounts_f42
    CHECK (
      total_cents = tax_base_cents + vat_amount_cents
      AND abs(total_cents) <= 10000000
      AND abs(tax_base_cents) <= 10000000
      AND abs(vat_amount_cents) <= 10000000
      AND (
        document_kind = 'rectifying'
        OR (tax_base_cents >= 0 AND vat_amount_cents >= 0 AND total_cents >= 0)
      )
    ),
  ADD CONSTRAINT chk_invoicing_documents_rectification_f42
    CHECK (
      (
        document_kind <> 'rectifying'
        AND rectified_document_id IS NULL
        AND rectification_mode IS NULL
      )
      OR
      (
        document_kind = 'rectifying'
        AND rectified_document_id IS NOT NULL
        AND rectification_mode IN ('differences', 'substitution')
        AND (rectification_type IS NULL OR rectification_type IN ('total_reversal', 'partial_reduction', 'amount_increase', 'fiscal_data', 'vat_correction'))
      )
    );

ALTER TABLE public.invoicing_document_lines
  ADD CONSTRAINT chk_invoicing_lines_amounts_f42
    CHECK (
      total_cents = tax_base_cents + vat_amount_cents
      AND abs(total_cents) <= 10000000
      AND abs(tax_base_cents) <= 10000000
      AND abs(vat_amount_cents) <= 10000000
      AND abs(unit_price_cents) <= 10000000
    );

-- 3. Serie independiente para rectificativas en invoicing_sim_sequences
--    Conserva intacto el contador existente (standard) de SIM-GR-2026-0001.
ALTER TABLE public.invoicing_sim_sequences
  ADD COLUMN IF NOT EXISTS series_type varchar(20) NOT NULL DEFAULT 'standard';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invoicing_sim_sequences'::regclass
      AND conname = 'chk_invoicing_sim_sequences_series_type'
  ) THEN
    ALTER TABLE public.invoicing_sim_sequences
      ADD CONSTRAINT chk_invoicing_sim_sequences_series_type
      CHECK (series_type IN ('standard', 'rectifying'));
  END IF;
END
$$;

ALTER TABLE public.invoicing_sim_sequences
  DROP CONSTRAINT IF EXISTS invoicing_sim_sequences_pkey;

ALTER TABLE public.invoicing_sim_sequences
  ADD CONSTRAINT invoicing_sim_sequences_pkey PRIMARY KEY (house_id, fiscal_year, series_type);

-- 4. Reforzar trigger de inmutabilidad para proteger también los campos de rectificación
CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_document()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Confirmed test invoices cannot be deleted (document_id=%).', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.environment_mode IS DISTINCT FROM OLD.environment_mode
       OR NEW.document_number IS DISTINCT FROM OLD.document_number
       OR NEW.document_kind IS DISTINCT FROM OLD.document_kind
       OR NEW.origin_type IS DISTINCT FROM OLD.origin_type
       OR NEW.source_booking_id IS DISTINCT FROM OLD.source_booking_id
       OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
       OR NEW.house_id IS DISTINCT FROM OLD.house_id
       OR NEW.proposed_issue_date IS DISTINCT FROM OLD.proposed_issue_date
       OR NEW.issued_at_date IS DISTINCT FROM OLD.issued_at_date
       OR NEW.operation_date IS DISTINCT FROM OLD.operation_date
       OR NEW.tax_treatment IS DISTINCT FROM OLD.tax_treatment
       OR NEW.vat_rate_bps IS DISTINCT FROM OLD.vat_rate_bps
       OR NEW.exempt_reason IS DISTINCT FROM OLD.exempt_reason
       OR NEW.tax_base_cents IS DISTINCT FROM OLD.tax_base_cents
       OR NEW.vat_amount_cents IS DISTINCT FROM OLD.vat_amount_cents
       OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
       OR NEW.previously_invoiced_advance_cents IS DISTINCT FROM OLD.previously_invoiced_advance_cents
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.is_complete IS DISTINCT FROM OLD.is_complete
       OR NEW.issuer_snapshot IS DISTINCT FROM OLD.issuer_snapshot
       OR NEW.customer_snapshot IS DISTINCT FROM OLD.customer_snapshot
       OR NEW.stay_snapshot IS DISTINCT FROM OLD.stay_snapshot
       OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
       OR NEW.rectified_document_id IS DISTINCT FROM OLD.rectified_document_id
       OR NEW.rectified_document_number IS DISTINCT FROM OLD.rectified_document_number
       OR NEW.rectified_document_date IS DISTINCT FROM OLD.rectified_document_date
       OR NEW.rectification_mode IS DISTINCT FROM OLD.rectification_mode
       OR NEW.rectification_type IS DISTINCT FROM OLD.rectification_type
       OR NEW.rectification_reason IS DISTINCT FROM OLD.rectification_reason
    THEN
      RAISE EXCEPTION 'Confirmed test invoices are immutable; only PDF metadata can be updated (document_id=%).', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 5. Función RPC transaccional atómica de emisión de factura rectificativa de prueba
--    Asigna serie independiente SIM-R-GR-YYYY-NNNN / SIM-R-VA-YYYY-NNNN,
--    verifica saldo rectificable acumulado y mantiene inmutable la factura original.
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

  -- Bloquear la factura original para evitar concurrencia sobre el saldo rectificable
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

  -- Calcular saldo rectificable acumulado (original + rectificativas confirmadas previas)
  SELECT COALESCE(SUM(total_cents), 0) INTO v_accumulated_delta
  FROM public.invoicing_documents
  WHERE rectified_document_id = v_orig.id
    AND status = 'simulated_issued';

  v_effective_balance := v_orig.total_cents + v_accumulated_delta;

  IF p_total_cents < 0 AND (v_effective_balance + p_total_cents) < 0 THEN
    RAISE EXCEPTION 'RECTIFICATION_EXCEEDS_BALANCE:%', v_effective_balance;
  END IF;

  -- Si proviene de borrador, bloquearlo y verificar estado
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

  -- Serie independiente de rectificativas: SIM-R-GR-YYYY-NNNN / SIM-R-VA-YYYY-NNNN
  SELECT COALESCE(NULLIF(trim(series_prefix), ''), CASE WHEN v_orig.house_id = 'valles' THEN 'VA' ELSE 'GR' END)
    INTO v_house_prefix
  FROM public.invoicing_house_profiles
  WHERE house_id = v_orig.house_id
  LIMIT 1;

  IF v_house_prefix IS NULL THEN
    v_house_prefix := CASE WHEN v_orig.house_id = 'valles' THEN 'VA' ELSE 'GR' END;
  END IF;

  v_house_prefix := regexp_replace(upper(v_house_prefix), '^SIM-(R-)?', '');
  v_fiscal_year := EXTRACT(YEAR FROM COALESCE(p_issue_date, CURRENT_DATE))::integer;
  v_series_prefix := 'SIM-R-' || v_house_prefix;

  INSERT INTO public.invoicing_sim_sequences (house_id, fiscal_year, series_type, series_prefix, last_number, updated_at)
  VALUES (v_orig.house_id, v_fiscal_year, 'rectifying', v_series_prefix, 1, v_now)
  ON CONFLICT (house_id, fiscal_year, series_type)
  DO UPDATE SET
    series_prefix = EXCLUDED.series_prefix,
    last_number = public.invoicing_sim_sequences.last_number + 1,
    updated_at = v_now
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
      proposed_issue_date = COALESCE(p_issue_date, CURRENT_DATE),
      issued_at_date = COALESCE(p_issue_date, CURRENT_DATE),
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
      COALESCE(p_issue_date, CURRENT_DATE), NULL,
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
      issued_at_date = COALESCE(p_issue_date, CURRENT_DATE),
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

REVOKE ALL ON FUNCTION public.invoicing_issue_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.invoicing_issue_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text
) TO service_role;

-- Actualizar también invoicing_issue_test_invoice para especificar series_type = 'standard'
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
  p_concept text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_doc public.invoicing_documents%ROWTYPE;
  v_existing_issued_id uuid;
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

  v_fiscal_year := EXTRACT(YEAR FROM COALESCE(p_issue_date, CURRENT_DATE))::integer;
  v_series_prefix := CASE
    WHEN upper(v_house_prefix) LIKE 'SIM-%' THEN upper(v_house_prefix)
    ELSE 'SIM-' || upper(v_house_prefix)
  END;

  INSERT INTO public.invoicing_sim_sequences (house_id, fiscal_year, series_type, series_prefix, last_number, updated_at)
  VALUES (p_house_id, v_fiscal_year, 'standard', v_series_prefix, 1, v_now)
  ON CONFLICT (house_id, fiscal_year, series_type)
  DO UPDATE SET
    series_prefix = EXCLUDED.series_prefix,
    last_number = public.invoicing_sim_sequences.last_number + 1,
    updated_at = v_now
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
      proposed_issue_date = COALESCE(p_issue_date, CURRENT_DATE),
      issued_at_date = COALESCE(p_issue_date, CURRENT_DATE),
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
      source_booking_id, booking_id, house_id, proposed_issue_date, issued_at_date,
      operation_date, tax_treatment, vat_rate_bps, exempt_reason,
      tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
      currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
      version, created_by, created_at, updated_at
    ) VALUES (
      'staging_draft', 'draft', NULL, p_document_kind,
      CASE WHEN p_booking_id IS NOT NULL THEN 'booking' ELSE 'manual' END,
      p_booking_id, p_booking_id, p_house_id, COALESCE(p_issue_date, CURRENT_DATE), NULL,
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
      issued_at_date = COALESCE(p_issue_date, CURRENT_DATE),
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

COMMIT;
