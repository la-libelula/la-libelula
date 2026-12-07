-- ============================================================================
-- F5.3 — Numeración, integridad, idempotencia y persistencia atómica (STAGING)
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Script idempotente y transaccional.
-- Conserva intactas las 5 facturas de prueba existentes y todos los cobros.
-- NO activa series fiscales reales (siguen exclusivamente las series SIM-).
-- ============================================================================

BEGIN;

-- 1. Tabla de idempotencia estricta (reintentos ante doble pulsación o corte de red)
CREATE TABLE IF NOT EXISTS public.invoicing_idempotency_keys (
  idempotency_key varchar(128) PRIMARY KEY,
  operation varchar(40) NOT NULL,
  actor_user_id uuid NULL,
  request_hash char(64) NOT NULL,
  response_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.invoicing_idempotency_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.invoicing_idempotency_keys FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.invoicing_idempotency_keys TO service_role;

-- 2. Arquitectura preparada (INACTIVA) para numeración fiscal definitiva
--    Identificador estable de emisor (issuer_entity_id) + serie + ejercicio.
--    Se mantiene is_active = false en STAGING hasta autorización explícita en producción.
CREATE TABLE IF NOT EXISTS public.invoicing_fiscal_sequences (
  issuer_entity_id uuid NOT NULL,
  series_code varchar(24) NOT NULL,
  fiscal_year integer NOT NULL CHECK (fiscal_year BETWEEN 2024 AND 2100),
  scope_house_id varchar(50) NULL CHECK (scope_house_id IS NULL OR scope_house_id IN ('gredos', 'valles')),
  series_type varchar(20) NOT NULL DEFAULT 'standard' CHECK (series_type IN ('standard', 'rectifying')),
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  is_active boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer_entity_id, series_code, fiscal_year)
);

ALTER TABLE public.invoicing_fiscal_sequences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.invoicing_fiscal_sequences FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.invoicing_fiscal_sequences TO service_role;

-- Sembrar en estado INACTIVO (is_active = false) las 4 series propuestas para el emisor actual
INSERT INTO public.invoicing_fiscal_sequences (
  issuer_entity_id, series_code, fiscal_year, scope_house_id, series_type, last_number, is_active
)
SELECT
  ip.issuer_entity_id,
  s.series_code,
  EXTRACT(YEAR FROM CURRENT_DATE)::integer,
  s.scope_house_id,
  s.series_type,
  0,
  false
FROM public.invoicing_issuer_profiles ip
CROSS JOIN (
  VALUES
    ('GR', 'gredos', 'standard'),
    ('VA', 'valles', 'standard'),
    ('R-GR', 'gredos', 'rectifying'),
    ('R-VA', 'valles', 'rectifying')
) AS s(series_code, scope_house_id, series_type)
WHERE ip.is_active = true
  AND ip.issuer_entity_id IS NOT NULL
ON CONFLICT (issuer_entity_id, series_code, fiscal_year) DO NOTHING;

-- 3. Ampliar pdf_status para permitir bloqueo atómico 'generating' ante reintentos simultáneos
--    y reforzar trigger de inmutabilidad para impedir sobrescribir un PDF ya en estado 'ready'
ALTER TABLE public.invoicing_documents
  DROP CONSTRAINT IF EXISTS chk_invoicing_documents_pdf_status_f31;

ALTER TABLE public.invoicing_documents
  ADD CONSTRAINT chk_invoicing_documents_pdf_status_f31
    CHECK (pdf_status IN ('not_generated', 'pending', 'generating', 'ready', 'failed'));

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
       OR NEW.source_payment_id IS DISTINCT FROM OLD.source_payment_id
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

    -- Conservar el PDF original una vez generado con éxito (pdf_status = 'ready')
    IF OLD.pdf_status = 'ready' AND OLD.pdf_storage_path IS NOT NULL THEN
      IF NEW.pdf_storage_path IS DISTINCT FROM OLD.pdf_storage_path
         OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256
         OR NEW.pdf_status IS DISTINCT FROM OLD.pdf_status
      THEN
        RAISE EXCEPTION 'Original stored PDF is immutable once ready (document_id=%).', OLD.id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 4. RPC transaccional atómica de guardado de borradores (cabecera + líneas + auditoría + versión + idempotencia)
--    Resuelve la limitación pendiente desde F2.5: ante cualquier fallo revierte toda la operación.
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
  p_rectification_reason text DEFAULT NULL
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
  v_line public.invoicing_document_lines%ROWTYPE;
  v_is_admin boolean;
  v_now timestamptz := now();
  v_created boolean := false;
  v_before_meta jsonb := NULL;
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  -- Idempotencia estricta ante reintentos
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_idem
    FROM public.invoicing_idempotency_keys
    WHERE idempotency_key = trim(p_idempotency_key);

    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
    END IF;
  END IF;

  IF p_house_id NOT IN ('gredos', 'valles') THEN
    RAISE EXCEPTION 'Alojamiento no válido.';
  END IF;
  IF p_document_kind NOT IN ('full', 'advance', 'final', 'rectifying') THEN
    RAISE EXCEPTION 'Tipo de borrador no válido.';
  END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents THEN
    RAISE EXCEPTION 'Descuadre fiscal en borrador: base + IVA <> total.';
  END IF;
  IF p_concept IS NULL OR length(trim(p_concept)) < 3 THEN
    RAISE EXCEPTION 'El concepto del borrador es obligatorio.';
  END IF;

  -- Localizar borrador existente con bloqueo FOR UPDATE
  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.invoicing_documents
    WHERE id = p_draft_id
    FOR UPDATE;

    IF FOUND AND v_existing.status <> 'draft' THEN
      RAISE EXCEPTION 'ALREADY_ISSUED';
    END IF;
  END IF;

  -- Deduplicación sin impedir múltiples anticipos legítimos sobre la misma reserva
  IF v_existing.id IS NULL AND p_booking_id IS NOT NULL THEN
    IF p_document_kind IN ('full', 'final') THEN
      SELECT * INTO v_existing
      FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id
        AND status = 'draft'
        AND document_kind IN ('full', 'final')
      ORDER BY updated_at DESC
      LIMIT 1
      FOR UPDATE;
    ELSIF p_document_kind = 'advance' AND p_source_payment_id IS NOT NULL THEN
      SELECT * INTO v_existing
      FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id
        AND source_payment_id = p_source_payment_id
        AND status = 'draft'
        AND document_kind = 'advance'
      ORDER BY updated_at DESC
      LIMIT 1
      FOR UPDATE;
    END IF;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    -- Control optimista de versión para evitar sobrescrituras accidentales
    IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
      RAISE EXCEPTION 'VERSION_CONFLICT:%', v_existing.version;
    END IF;

    v_before_meta := jsonb_build_object(
      'id', v_existing.id,
      'status', v_existing.status,
      'document_kind', v_existing.document_kind,
      'total_cents', v_existing.total_cents,
      'version', v_existing.version
    );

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
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    )
    RETURNING * INTO v_line;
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
      'staging_draft', 'draft', NULL, p_document_kind,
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
    )
    RETURNING * INTO v_doc;

    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    )
    RETURNING * INTO v_line;
  END IF;

  INSERT INTO public.invoicing_audit_log (
    entity_type, target_document_id, target_entity_id, action,
    actor_user_id, before_state, after_state
  ) VALUES (
    'document_draft',
    v_doc.id,
    v_doc.id,
    CASE WHEN v_created THEN 'create_draft' ELSE 'update_draft' END,
    p_actor_user_id,
    v_before_meta,
    jsonb_build_object(
      'id', v_doc.id,
      'status', v_doc.status,
      'document_kind', v_doc.document_kind,
      'house_id', v_doc.house_id,
      'total_cents', v_doc.total_cents,
      'is_complete', v_doc.is_complete,
      'version', v_doc.version
    )
  );

  v_result := jsonb_build_object(
    'doc', to_jsonb(v_doc),
    'lines', jsonb_build_array(to_jsonb(v_line)),
    'created', v_created
  );

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (
      idempotency_key, operation, actor_user_id, request_hash, response_payload
    ) VALUES (
      trim(p_idempotency_key), 'save_draft', p_actor_user_id, p_request_hash, v_result
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoicing_rpc_save_draft(
  uuid, uuid, integer, varchar, char, uuid, uuid, varchar, varchar, date, date,
  varchar, integer, text, bigint, bigint, bigint, bigint, boolean, jsonb, jsonb,
  jsonb, text, uuid, varchar, date, varchar, varchar, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.invoicing_rpc_save_draft(
  uuid, uuid, integer, varchar, char, uuid, uuid, varchar, varchar, date, date,
  varchar, integer, text, bigint, bigint, bigint, bigint, boolean, jsonb, jsonb,
  jsonb, text, uuid, varchar, date, varchar, varchar, text
) TO service_role;

-- 5. Reforzar RPC de emisión ordinaria con idempotencia estricta + bloqueo de reserva (concurrencia)
DROP FUNCTION IF EXISTS public.invoicing_issue_test_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid
);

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
  v_doc public.invoicing_documents%ROWTYPE;
  v_payment public.invoicing_payments%ROWTYPE;
  v_booking_total_cents bigint;
  v_existing_issued_id uuid;
  v_existing_adv_cents bigint := 0;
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
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  -- Idempotencia estricta ante doble pulsación o reintento tras pérdida de conexión
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_idem
    FROM public.invoicing_idempotency_keys
    WHERE idempotency_key = trim(p_idempotency_key);

    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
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

  -- Bloqueo exclusivo de la reserva para serializar emisiones simultáneas sobre la misma reserva
  IF p_booking_id IS NOT NULL THEN
    SELECT round(COALESCE(total_amount, 0) * 100)::bigint INTO v_booking_total_cents
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BOOKING_NOT_FOUND';
    END IF;

    -- Calcular anticipos netos confirmados actuales (incluyendo sus rectificativas)
    SELECT COALESCE(SUM(
      CASE
        WHEN d.document_kind = 'advance' THEN d.total_cents
        WHEN d.document_kind = 'rectifying' AND EXISTS (
          SELECT 1 FROM public.invoicing_documents a
          WHERE a.id = d.rectified_document_id AND a.document_kind = 'advance'
        ) THEN d.total_cents
        ELSE 0
      END
    ), 0) INTO v_existing_adv_cents
    FROM public.invoicing_documents d
    WHERE d.source_booking_id = p_booking_id
      AND d.status = 'simulated_issued';

    -- Impedir emisión duplicada de íntegra/final (incluso en reservas con total_amount = 0 editado manualmente)
    IF p_document_kind IN ('full', 'final') THEN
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

    IF p_document_kind = 'full' AND v_existing_adv_cents > 0 THEN
      RAISE EXCEPTION 'ADVANCES_EXIST_USE_FINAL';
    END IF;

    IF p_document_kind = 'advance' THEN
      IF v_booking_total_cents <= 0 THEN
        RAISE EXCEPTION 'BOOKING_ZERO_AMOUNT_NO_ADVANCE';
      END IF;
      IF v_existing_adv_cents + p_total_cents > v_booking_total_cents THEN
        RAISE EXCEPTION 'ADVANCE_EXCEEDS_BOOKING_BALANCE';
      END IF;
    END IF;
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
      'total_cents', v_doc.total_cents,
      'version', v_doc.version
    )
  );

  v_result := to_jsonb(v_doc);

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (
      idempotency_key, operation, actor_user_id, request_hash, response_payload
    ) VALUES (
      trim(p_idempotency_key), 'issue_test_invoice', p_actor_user_id, p_request_hash, v_result
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoicing_issue_test_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.invoicing_issue_test_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) TO service_role;

-- 6. Reforzar RPC de emisión rectificativa con idempotencia estricta
DROP FUNCTION IF EXISTS public.invoicing_issue_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text
);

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
  p_concept text,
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
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_idem
    FROM public.invoicing_idempotency_keys
    WHERE idempotency_key = trim(p_idempotency_key);

    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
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
      'total_cents', v_doc.total_cents,
      'effective_balance_after_cents', v_effective_balance + v_doc.total_cents,
      'version', v_doc.version
    )
  );

  v_result := to_jsonb(v_doc);

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (
      idempotency_key, operation, actor_user_id, request_hash, response_payload
    ) VALUES (
      trim(p_idempotency_key), 'issue_rectifying_invoice', p_actor_user_id, p_request_hash, v_result
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoicing_issue_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text, varchar, char
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.invoicing_issue_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text, varchar, char
) TO service_role;

COMMIT;
