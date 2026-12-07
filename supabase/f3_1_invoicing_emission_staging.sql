-- ============================================================================
-- F3.1 — Emisión atómica de facturas de prueba (simulación) y bucket PDF privado
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Script idempotente y transaccional. No modifica reservas ni borradores existentes.
-- ============================================================================

BEGIN;

-- 1. Ampliar invoicing_documents con metadatos de emisión y almacenamiento PDF
ALTER TABLE public.invoicing_documents
  ADD COLUMN IF NOT EXISTS issued_by uuid NULL,
  ADD COLUMN IF NOT EXISTS pdf_storage_bucket varchar(80) NULL,
  ADD COLUMN IF NOT EXISTS pdf_storage_path text NULL,
  ADD COLUMN IF NOT EXISTS pdf_status varchar(24) NOT NULL DEFAULT 'not_generated',
  ADD COLUMN IF NOT EXISTS pdf_generated_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS pdf_error text NULL,
  ADD COLUMN IF NOT EXISTS pdf_sha256 char(64) NULL;

-- 2. Actualizar restricciones CHECK de F2 (solo borrador) para permitir F3.1 (simulated_issued + SIM-...)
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
        pg_get_constraintdef(oid) ~ 'status'
        OR pg_get_constraintdef(oid) ~ 'document_number'
        OR pg_get_constraintdef(oid) ~ 'environment_mode'
        OR pg_get_constraintdef(oid) ~ 'pdf_status'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.invoicing_documents DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE public.invoicing_documents
  ADD CONSTRAINT chk_invoicing_documents_status_f31
    CHECK (status IN ('draft', 'simulated_issued')),
  ADD CONSTRAINT chk_invoicing_documents_env_f31
    CHECK (environment_mode IN ('staging_draft', 'staging_simulation')),
  ADD CONSTRAINT chk_invoicing_documents_numbering_f31
    CHECK (
      (status = 'draft' AND document_number IS NULL AND issued_at_date IS NULL)
      OR
      (status = 'simulated_issued' AND document_number IS NOT NULL AND document_number LIKE 'SIM-%' AND issued_at_date IS NOT NULL)
    ),
  ADD CONSTRAINT chk_invoicing_documents_pdf_status_f31
    CHECK (pdf_status IN ('not_generated', 'pending', 'ready', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoicing_documents_number_not_null
  ON public.invoicing_documents (document_number)
  WHERE document_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoicing_documents_booking_full_issued
  ON public.invoicing_documents (source_booking_id)
  WHERE status = 'simulated_issued'
    AND source_booking_id IS NOT NULL
    AND document_kind IN ('full', 'final');

-- 3. Tabla de secuencias de simulación diferenciada por alojamiento y ejercicio
CREATE TABLE IF NOT EXISTS public.invoicing_sim_sequences (
  house_id varchar(50) NOT NULL CHECK (house_id IN ('gredos', 'valles')),
  fiscal_year integer NOT NULL CHECK (fiscal_year BETWEEN 2024 AND 2100),
  series_prefix varchar(24) NOT NULL,
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (house_id, fiscal_year)
);

ALTER TABLE public.invoicing_sim_sequences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.invoicing_sim_sequences FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.invoicing_sim_sequences TO service_role;

-- 4. Triggers de inmutabilidad para facturas de prueba confirmadas (status <> 'draft')
--    - Impide DELETE de documentos confirmados.
--    - Impide modificar cualquier campo fiscal/económico/snapshot/número de documentos confirmados.
--    - Permite exclusivamente actualizar metadatos de PDF (pdf_*) y updated_at para reintentos de generación de PDF.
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
    THEN
      RAISE EXCEPTION 'Confirmed test invoices are immutable; only PDF metadata can be updated (document_id=%).', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_document ON public.invoicing_documents;
CREATE TRIGGER trg_invoicing_guard_confirmed_document
  BEFORE UPDATE OR DELETE ON public.invoicing_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.invoicing_guard_confirmed_document();

CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_lines()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_doc_id uuid;
  v_status varchar(40);
BEGIN
  v_doc_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  SELECT status INTO v_status FROM public.invoicing_documents WHERE id = v_doc_id;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'Lines of confirmed test invoices cannot be modified or deleted (document_id=%).', v_doc_id;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_lines ON public.invoicing_document_lines;
CREATE TRIGGER trg_invoicing_guard_confirmed_lines
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoicing_document_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.invoicing_guard_confirmed_lines();

-- 5. Función RPC transaccional atómica de emisión y numeración de simulación
--    Bloquea borrador + secuencia (house_id, fiscal_year) + actualiza líneas + registra auditoría en 1 transacción.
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
  -- Verificar administrador autorizado si se proporciona actor
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id
    ) INTO v_is_admin;
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH';
    END IF;
  END IF;

  -- Validaciones económicas en céntimos
  IF p_house_id NOT IN ('gredos', 'valles') THEN
    RAISE EXCEPTION 'Alojamiento no válido.';
  END IF;
  IF p_document_kind NOT IN ('full', 'advance', 'final') THEN
    RAISE EXCEPTION 'Tipo de documento no soportado para emisión de prueba.';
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

  -- Bloquear borrador existente si se indica p_draft_id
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

  -- Evitar emisión duplicada de factura íntegra/final para la misma reserva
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

  -- Obtener prefijo de serie del alojamiento (siempre bajo prefijo SIM- en STAGING)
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

  -- Incremento atómico de secuencia con bloqueo de fila
  INSERT INTO public.invoicing_sim_sequences (house_id, fiscal_year, series_prefix, last_number, updated_at)
  VALUES (p_house_id, v_fiscal_year, v_series_prefix, 1, v_now)
  ON CONFLICT (house_id, fiscal_year)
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

    -- Actualizar líneas mientras el documento sigue en estado draft
    DELETE FROM public.invoicing_document_lines WHERE document_id = v_doc.id;
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    );

    -- Promover a factura de prueba confirmada (inmutable a partir de aquí)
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
    -- Emisión directa desde reserva sin borrador previo: crear primero en draft, añadir línea y confirmar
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

  -- Auditoría inmutable sin PII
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

REVOKE ALL ON FUNCTION public.invoicing_issue_test_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.invoicing_issue_test_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text
) TO service_role;

REVOKE ALL ON FUNCTION public.invoicing_guard_confirmed_document() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invoicing_guard_confirmed_lines() FROM PUBLIC, anon, authenticated;

-- 6. Bucket privado de STAGING para almacenar los PDF de facturas de prueba
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'invoicing-pdfs-staging',
  'invoicing-pdfs-staging',
  false,
  10485760,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf'];

COMMIT;
