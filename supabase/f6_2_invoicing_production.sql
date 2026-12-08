-- =============================================================================
-- F6.2 — Script consolidado de implantación en PRODUCCIÓN (PREPARADO, NO EJECUTAR EN F6.1)
-- Proyecto objetivo futuro: bclwefmdnjtrqitokmey (tras validar f6_1_check_production_readonly.sql)
-- Principios:
--   - CERO tablas SIM- (no crea invoicing_sim_sequences ni datos ficticios).
--   - NO modifica public.bookings ni public.authorized_admins ni datos existentes.
--   - Crea las series definitivas GR, VA, R-GR, R-VA en estado INACTIVO (is_active = false).
--   - Crea el bucket privado invoicing-pdfs-prod (public = false, solo application/pdf).
--   - Emisión real controlada por RPCs dedicadas (invoicing_issue_fiscal_*) + flag en servidor.
-- =============================================================================

BEGIN;

-- 1. Perfil del emisor (sin datos ficticios; el propietario completará los datos reales del 036 en Configuración fiscal)
CREATE TABLE IF NOT EXISTS public.invoicing_issuer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL DEFAULT '',
  tax_id varchar(32) NOT NULL DEFAULT '',
  address_line text NOT NULL DEFAULT '',
  postal_code varchar(16) NOT NULL DEFAULT '',
  city varchar(120) NOT NULL DEFAULT '',
  province varchar(120) NOT NULL DEFAULT '',
  country_code varchar(8) NOT NULL DEFAULT 'ES',
  email varchar(180) NULL,
  phone varchar(50) NULL,
  default_vat_rate_bps integer NOT NULL DEFAULT 1000 CHECK (default_vat_rate_bps IN (0, 1000, 2100)),
  default_pricing_mode varchar(24) NOT NULL DEFAULT 'vat_included'
    CHECK (default_pricing_mode IN ('vat_included', 'vat_excluded')),
  simplified_limit_cents bigint NOT NULL DEFAULT 40000 CHECK (simplified_limit_cents IN (40000, 300000)),
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Perfiles por alojamiento (Gredos y Valles)
CREATE TABLE IF NOT EXISTS public.invoicing_house_profiles (
  house_id varchar(16) PRIMARY KEY CHECK (house_id IN ('gredos', 'valles')),
  commercial_name text NOT NULL,
  series_prefix varchar(16) NOT NULL,
  rectifying_series_prefix varchar(16) NOT NULL,
  default_vat_rate_bps integer NOT NULL DEFAULT 1000 CHECK (default_vat_rate_bps IN (0, 1000, 2100)),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.invoicing_house_profiles (house_id, commercial_name, series_prefix, rectifying_series_prefix, default_vat_rate_bps)
VALUES
  ('gredos', 'La Libélula de Gredos', 'GR', 'R-GR', 1000),
  ('valles', 'La Libélula de Valles', 'VA', 'R-VA', 1000)
ON CONFLICT (house_id) DO NOTHING;

-- 3. Series fiscales definitivas (nacen INACTIVAS is_active = false hasta autorización expresa)
CREATE TABLE IF NOT EXISTS public.invoicing_fiscal_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  house_id varchar(16) NOT NULL CHECK (house_id IN ('gredos', 'valles')),
  series_type varchar(16) NOT NULL CHECK (series_type IN ('standard', 'rectifying')),
  series_code varchar(16) NOT NULL CHECK (series_code IN ('GR', 'VA', 'R-GR', 'R-VA')),
  fiscal_year integer NOT NULL CHECK (fiscal_year BETWEEN 2026 AND 2100),
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (house_id, series_type, fiscal_year),
  UNIQUE (series_code, fiscal_year)
);

INSERT INTO public.invoicing_fiscal_sequences (house_id, series_type, series_code, fiscal_year, last_number, is_active)
VALUES
  ('gredos', 'standard', 'GR', 2026, 0, false),
  ('valles', 'standard', 'VA', 2026, 0, false),
  ('gredos', 'rectifying', 'R-GR', 2026, 0, false),
  ('valles', 'rectifying', 'R-VA', 2026, 0, false)
ON CONFLICT (house_id, series_type, fiscal_year) DO NOTHING;

-- 4. Cobros inmutables asociados a reservas
CREATE TABLE IF NOT EXISTS public.invoicing_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  house_id varchar(16) NOT NULL CHECK (house_id IN ('gredos', 'valles')),
  movement_type varchar(16) NOT NULL DEFAULT 'payment' CHECK (movement_type IN ('payment', 'reversal')),
  payment_scope varchar(32) NOT NULL DEFAULT 'gross_customer'
    CHECK (payment_scope IN ('gross_customer', 'platform_net_payout')),
  payment_method varchar(32) NOT NULL
    CHECK (payment_method IN ('bizum', 'bank_transfer', 'card', 'cash', 'platform', 'other')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  payment_date date NOT NULL,
  reverses_payment_id uuid NULL REFERENCES public.invoicing_payments(id),
  notes text NULL,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoicing_payments_booking
  ON public.invoicing_payments (source_booking_id, payment_date DESC);

-- 5. Documentos de facturación (borradores y facturas fiscales reales inmutables)
CREATE TABLE IF NOT EXISTS public.invoicing_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment_mode varchar(24) NOT NULL DEFAULT 'production_draft'
    CHECK (environment_mode IN ('production_draft', 'production_fiscal')),
  status varchar(24) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued')),
  document_number varchar(48) NULL UNIQUE,
  document_kind varchar(24) NOT NULL DEFAULT 'full'
    CHECK (document_kind IN ('full', 'advance', 'final', 'rectifying')),
  origin_type varchar(24) NOT NULL DEFAULT 'booking' CHECK (origin_type IN ('booking', 'manual')),
  source_booking_id uuid NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  booking_id uuid NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  source_payment_id uuid NULL REFERENCES public.invoicing_payments(id) ON DELETE RESTRICT,
  house_id varchar(16) NOT NULL CHECK (house_id IN ('gredos', 'valles')),
  proposed_issue_date date NULL,
  issued_at_date date NULL,
  operation_date date NULL,
  tax_treatment varchar(24) NOT NULL DEFAULT 'taxable'
    CHECK (tax_treatment IN ('taxable', 'taxable_zero', 'exempt', 'not_subject')),
  vat_rate_bps integer NOT NULL DEFAULT 1000 CHECK (vat_rate_bps IN (0, 1000, 2100)),
  exempt_reason text NULL,
  tax_base_cents bigint NOT NULL DEFAULT 0,
  vat_amount_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  previously_invoiced_advance_cents bigint NOT NULL DEFAULT 0,
  currency char(3) NOT NULL DEFAULT 'EUR',
  is_complete boolean NOT NULL DEFAULT false,
  issuer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  customer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  stay_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  rectified_document_id uuid NULL REFERENCES public.invoicing_documents(id),
  rectified_document_number varchar(48) NULL,
  rectified_document_date date NULL,
  rectification_mode varchar(24) NULL CHECK (rectification_mode IS NULL OR rectification_mode IN ('differences', 'substitution')),
  rectification_type varchar(32) NULL CHECK (rectification_type IS NULL OR rectification_type IN ('total_reversal', 'partial_reduction', 'amount_increase', 'fiscal_data', 'vat_correction')),
  rectification_reason text NULL,
  pdf_storage_bucket varchar(64) NULL,
  pdf_storage_path text NULL,
  pdf_status varchar(24) NOT NULL DEFAULT 'not_generated'
    CHECK (pdf_status IN ('not_generated', 'pending', 'generating', 'ready', 'failed')),
  pdf_generated_at timestamptz NULL,
  pdf_error text NULL,
  pdf_sha256 char(64) NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_invoicing_docs_math CHECK (tax_base_cents + vat_amount_cents = total_cents),
  CONSTRAINT chk_invoicing_docs_issued_fields CHECK (
    (status = 'draft' AND document_number IS NULL AND issued_at_date IS NULL)
    OR (status = 'issued' AND document_number IS NOT NULL AND issued_at_date IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_invoicing_documents_status_date
  ON public.invoicing_documents (status, issued_at_date DESC);
CREATE INDEX IF NOT EXISTS idx_invoicing_documents_booking
  ON public.invoicing_documents (source_booking_id);
CREATE INDEX IF NOT EXISTS idx_invoicing_documents_rectified
  ON public.invoicing_documents (rectified_document_id)
  WHERE rectified_document_id IS NOT NULL;

-- 6. Líneas de documentos
CREATE TABLE IF NOT EXISTS public.invoicing_document_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.invoicing_documents(id) ON DELETE CASCADE,
  line_order integer NOT NULL DEFAULT 1,
  concept text NOT NULL,
  quantity numeric(10, 2) NOT NULL DEFAULT 1,
  unit_price_cents bigint NOT NULL DEFAULT 0,
  tax_treatment varchar(24) NOT NULL DEFAULT 'taxable',
  vat_rate_bps integer NOT NULL DEFAULT 1000,
  tax_base_cents bigint NOT NULL DEFAULT 0,
  vat_amount_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoicing_lines_doc
  ON public.invoicing_document_lines (document_id, line_order);

-- 7. Clasificaciones administrativas de reservas (aplazada / no facturable)
CREATE TABLE IF NOT EXISTS public.invoicing_booking_classifications (
  booking_id uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  classification varchar(24) NOT NULL DEFAULT 'normal'
    CHECK (classification IN ('normal', 'deferred', 'non_billable')),
  reason_code varchar(64) NULL,
  reason_label text NULL,
  review_date date NULL,
  notes text NULL,
  updated_by uuid NULL,
  classified_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Claves de idempotencia
CREATE TABLE IF NOT EXISTS public.invoicing_idempotency_keys (
  idempotency_key varchar(128) PRIMARY KEY,
  operation varchar(40) NOT NULL,
  actor_user_id uuid NULL,
  request_hash char(64) NOT NULL,
  response_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Auditoría inmutable del módulo
CREATE TABLE IF NOT EXISTS public.invoicing_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type varchar(40) NOT NULL,
  target_document_id uuid NULL,
  target_entity_id uuid NULL,
  action varchar(40) NOT NULL,
  actor_user_id uuid NULL,
  before_state jsonb NULL,
  after_state jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoicing_audit_created
  ON public.invoicing_audit_log (created_at DESC);

-- 10. Triggers de inmutabilidad absoluta sobre facturas confirmadas (status = 'issued') y sus líneas
CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_document()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'issued' THEN
      RAISE EXCEPTION 'Confirmed fiscal invoices cannot be deleted (document_id=%).', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'issued' THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.environment_mode IS DISTINCT FROM OLD.environment_mode
       OR NEW.document_number IS DISTINCT FROM OLD.document_number
       OR NEW.document_kind IS DISTINCT FROM OLD.document_kind
       OR NEW.house_id IS DISTINCT FROM OLD.house_id
       OR NEW.issued_at_date IS DISTINCT FROM OLD.issued_at_date
       OR NEW.operation_date IS DISTINCT FROM OLD.operation_date
       OR NEW.tax_treatment IS DISTINCT FROM OLD.tax_treatment
       OR NEW.vat_rate_bps IS DISTINCT FROM OLD.vat_rate_bps
       OR NEW.exempt_reason IS DISTINCT FROM OLD.exempt_reason
       OR NEW.tax_base_cents IS DISTINCT FROM OLD.tax_base_cents
       OR NEW.vat_amount_cents IS DISTINCT FROM OLD.vat_amount_cents
       OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
       OR NEW.previously_invoiced_advance_cents IS DISTINCT FROM OLD.previously_invoiced_advance_cents
       OR NEW.issuer_snapshot IS DISTINCT FROM OLD.issuer_snapshot
       OR NEW.customer_snapshot IS DISTINCT FROM OLD.customer_snapshot
       OR NEW.stay_snapshot IS DISTINCT FROM OLD.stay_snapshot
       OR NEW.rectified_document_id IS DISTINCT FROM OLD.rectified_document_id
       OR NEW.rectification_mode IS DISTINCT FROM OLD.rectification_mode
       OR NEW.rectification_type IS DISTINCT FROM OLD.rectification_type
       OR NEW.rectification_reason IS DISTINCT FROM OLD.rectification_reason
    THEN
      RAISE EXCEPTION 'Confirmed fiscal invoices are immutable; only PDF metadata can be updated (document_id=%).', OLD.id;
    END IF;

    IF OLD.pdf_status = 'ready' AND (
       NEW.pdf_status IS DISTINCT FROM OLD.pdf_status
       OR NEW.pdf_storage_path IS DISTINCT FROM OLD.pdf_storage_path
       OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256
    ) THEN
      RAISE EXCEPTION 'Original PDF metadata is immutable once ready (document_id=%).', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_document ON public.invoicing_documents;
CREATE TRIGGER trg_invoicing_guard_confirmed_document
  BEFORE UPDATE OR DELETE ON public.invoicing_documents
  FOR EACH ROW EXECUTE FUNCTION public.invoicing_guard_confirmed_document();

CREATE OR REPLACE FUNCTION public.invoicing_guard_confirmed_lines()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status varchar(24);
  v_doc_id uuid := COALESCE(NEW.document_id, OLD.document_id);
BEGIN
  SELECT status INTO v_status FROM public.invoicing_documents WHERE id = v_doc_id;
  IF v_status = 'issued' THEN
    RAISE EXCEPTION 'Lines of confirmed fiscal invoices are immutable (document_id=%).', v_doc_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_invoicing_guard_confirmed_lines ON public.invoicing_document_lines;
CREATE TRIGGER trg_invoicing_guard_confirmed_lines
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoicing_document_lines
  FOR EACH ROW EXECUTE FUNCTION public.invoicing_guard_confirmed_lines();

-- 11. RPC de emisión fiscal real ordinaria (exige serie definitiva is_active = true)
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
  v_doc public.invoicing_documents%ROWTYPE;
  v_effective_issue_date date := COALESCE(p_issue_date, CURRENT_DATE);
  v_last_series_date date;
  v_fiscal_year integer := EXTRACT(YEAR FROM v_effective_issue_date)::integer;
  v_next_seq integer;
  v_doc_number varchar(48);
  v_is_admin boolean;
  v_now timestamptz := now();
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_idem FROM public.invoicing_idempotency_keys WHERE idempotency_key = trim(p_idempotency_key);
    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
    END IF;
  END IF;

  IF v_effective_issue_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'ISSUE_DATE_IN_FUTURE';
  END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents OR p_total_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_FISCAL_AMOUNTS';
  END IF;

  -- Bloquear reserva para serializar concurrencia
  IF p_booking_id IS NOT NULL THEN
    PERFORM 1 FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
    IF p_document_kind IN ('full', 'final') AND EXISTS (
      SELECT 1 FROM public.invoicing_documents
      WHERE source_booking_id = p_booking_id AND status = 'issued' AND document_kind IN ('full', 'final')
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_BOOKING_INVOICE';
    END IF;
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

  INSERT INTO public.invoicing_documents (
    environment_mode, status, document_number, document_kind, origin_type,
    source_booking_id, booking_id, source_payment_id, house_id, proposed_issue_date, issued_at_date,
    operation_date, tax_treatment, vat_rate_bps, exempt_reason,
    tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
    currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
    pdf_status, version, created_by, created_at, updated_at
  ) VALUES (
    'production_fiscal', 'issued', v_doc_number, p_document_kind,
    CASE WHEN p_booking_id IS NOT NULL THEN 'booking' ELSE 'manual' END,
    p_booking_id, p_booking_id, p_source_payment_id, p_house_id, v_effective_issue_date, v_effective_issue_date,
    COALESCE(p_operation_date, v_effective_issue_date), p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
    p_tax_base_cents, p_vat_amount_cents, p_total_cents, COALESCE(p_previously_invoiced_advance_cents, 0),
    'EUR', true, p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
    'pending', 1, p_actor_user_id, v_now, v_now
  ) RETURNING * INTO v_doc;

  INSERT INTO public.invoicing_document_lines (
    document_id, line_order, concept, quantity, unit_price_cents,
    tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
  ) VALUES (
    v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
    p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
  );

  IF p_draft_id IS NOT NULL THEN
    DELETE FROM public.invoicing_documents WHERE id = p_draft_id AND status = 'draft';
  END IF;

  INSERT INTO public.invoicing_audit_log (entity_type, target_document_id, target_entity_id, action, actor_user_id, after_state)
  VALUES ('fiscal_invoice', v_doc.id, v_doc.id, 'issue_fiscal_invoice', p_actor_user_id,
    jsonb_build_object('document_number', v_doc.document_number, 'total_cents', v_doc.total_cents));

  v_result := to_jsonb(v_doc);
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (idempotency_key, operation, actor_user_id, request_hash, response_payload)
    VALUES (trim(p_idempotency_key), 'issue_fiscal_invoice', p_actor_user_id, p_request_hash, v_result)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- 11b. RPC transaccional atómica de guardado de borradores en producción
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
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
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
    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    ) RETURNING * INTO v_line;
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

    INSERT INTO public.invoicing_document_lines (
      document_id, line_order, concept, quantity, unit_price_cents,
      tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
    ) VALUES (
      v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
      p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
    ) RETURNING * INTO v_line;
  END IF;

  INSERT INTO public.invoicing_audit_log (
    entity_type, target_document_id, target_entity_id, action, actor_user_id, before_state, after_state
  ) VALUES (
    'document_draft', v_doc.id, v_doc.id,
    CASE WHEN v_created THEN 'create_draft' ELSE 'update_draft' END,
    p_actor_user_id, v_before_meta,
    jsonb_build_object('id', v_doc.id, 'total_cents', v_doc.total_cents, 'version', v_doc.version)
  );

  v_result := jsonb_build_object('doc', to_jsonb(v_doc), 'lines', jsonb_build_array(to_jsonb(v_line)), 'created', v_created);

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (idempotency_key, operation, actor_user_id, request_hash, response_payload)
    VALUES (trim(p_idempotency_key), 'save_draft', p_actor_user_id, p_request_hash, v_result)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- 11c. RPC de emisión fiscal real rectificativa (exige serie definitiva R-GR/R-VA con is_active = true)
CREATE OR REPLACE FUNCTION public.invoicing_issue_fiscal_rectifying_invoice(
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
  v_seq public.invoicing_fiscal_sequences%ROWTYPE;
  v_doc public.invoicing_documents%ROWTYPE;
  v_effective_issue_date date := COALESCE(p_issue_date, CURRENT_DATE);
  v_fiscal_year integer := EXTRACT(YEAR FROM v_effective_issue_date)::integer;
  v_last_series_date date;
  v_accumulated_delta bigint;
  v_effective_balance bigint;
  v_next_seq integer;
  v_doc_number varchar(48);
  v_is_admin boolean;
  v_now timestamptz := now();
  v_result jsonb;
BEGIN
  IF p_actor_user_id IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.authorized_admins WHERE user_id = p_actor_user_id) INTO v_is_admin;
    IF NOT v_is_admin THEN RAISE EXCEPTION 'ADMIN_AUTHORIZATION_MISMATCH'; END IF;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_idem FROM public.invoicing_idempotency_keys WHERE idempotency_key = trim(p_idempotency_key);
    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_idem.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_idem.response_payload;
    END IF;
  END IF;

  IF v_effective_issue_date > CURRENT_DATE THEN RAISE EXCEPTION 'ISSUE_DATE_IN_FUTURE'; END IF;
  IF p_tax_base_cents + p_vat_amount_cents <> p_total_cents THEN RAISE EXCEPTION 'INVALID_FISCAL_AMOUNTS'; END IF;
  IF p_rectification_reason IS NULL OR length(trim(p_rectification_reason)) < 5 THEN
    RAISE EXCEPTION 'RECTIFICATION_REASON_REQUIRED';
  END IF;

  SELECT * INTO v_orig FROM public.invoicing_documents WHERE id = p_rectified_document_id FOR UPDATE;
  IF NOT FOUND OR v_orig.status <> 'issued' OR v_orig.document_kind = 'rectifying' THEN
    RAISE EXCEPTION 'ORIGINAL_INVOICE_NOT_RECTIFIABLE';
  END IF;

  SELECT COALESCE(sum(total_cents), 0) INTO v_accumulated_delta
  FROM public.invoicing_documents
  WHERE rectified_document_id = v_orig.id AND status = 'issued';
  v_effective_balance := v_orig.total_cents + v_accumulated_delta;

  IF p_total_cents < 0 AND (v_effective_balance + p_total_cents) < 0 THEN
    RAISE EXCEPTION 'RECTIFICATION_EXCEEDS_BALANCE';
  END IF;

  SELECT * INTO v_seq
  FROM public.invoicing_fiscal_sequences
  WHERE house_id = v_orig.house_id AND series_type = 'rectifying' AND fiscal_year = v_fiscal_year
  FOR UPDATE;

  IF NOT FOUND OR v_seq.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FISCAL_SERIES_INACTIVE';
  END IF;

  SELECT max(issued_at_date) INTO v_last_series_date
  FROM public.invoicing_documents
  WHERE status = 'issued' AND house_id = v_orig.house_id AND document_kind = 'rectifying'
    AND EXTRACT(YEAR FROM issued_at_date)::integer = v_fiscal_year;

  IF v_last_series_date IS NOT NULL AND v_effective_issue_date < v_last_series_date THEN
    RAISE EXCEPTION 'ISSUE_DATE_BEFORE_LAST_IN_SERIES:%', v_last_series_date;
  END IF;

  v_next_seq := v_seq.last_number + 1;
  UPDATE public.invoicing_fiscal_sequences SET last_number = v_next_seq, updated_at = v_now WHERE id = v_seq.id;
  v_doc_number := format('%s-%s-%s', v_seq.series_code, v_fiscal_year, lpad(v_next_seq::text, 4, '0'));

  INSERT INTO public.invoicing_documents (
    environment_mode, status, document_number, document_kind, origin_type,
    source_booking_id, booking_id, house_id, proposed_issue_date, issued_at_date,
    operation_date, tax_treatment, vat_rate_bps, exempt_reason,
    tax_base_cents, vat_amount_cents, total_cents, previously_invoiced_advance_cents,
    currency, is_complete, issuer_snapshot, customer_snapshot, stay_snapshot,
    rectified_document_id, rectified_document_number, rectified_document_date,
    rectification_mode, rectification_type, rectification_reason,
    pdf_status, version, created_by, created_at, updated_at
  ) VALUES (
    'production_fiscal', 'issued', v_doc_number, 'rectifying', v_orig.origin_type,
    v_orig.source_booking_id, v_orig.booking_id, v_orig.house_id, v_effective_issue_date, v_effective_issue_date,
    COALESCE(p_operation_date, v_orig.operation_date, v_effective_issue_date), p_tax_treatment, p_vat_rate_bps, p_exempt_reason,
    p_tax_base_cents, p_vat_amount_cents, p_total_cents, 0,
    'EUR', true, p_issuer_snapshot, p_customer_snapshot, p_stay_snapshot,
    v_orig.id, v_orig.document_number, v_orig.issued_at_date,
    p_rectification_mode, p_rectification_type, trim(p_rectification_reason),
    'pending', 1, p_actor_user_id, v_now, v_now
  ) RETURNING * INTO v_doc;

  INSERT INTO public.invoicing_document_lines (
    document_id, line_order, concept, quantity, unit_price_cents,
    tax_treatment, vat_rate_bps, tax_base_cents, vat_amount_cents, total_cents
  ) VALUES (
    v_doc.id, 1, trim(p_concept), 1, p_tax_base_cents,
    p_tax_treatment, p_vat_rate_bps, p_tax_base_cents, p_vat_amount_cents, p_total_cents
  );

  IF p_draft_id IS NOT NULL THEN
    DELETE FROM public.invoicing_documents WHERE id = p_draft_id AND status = 'draft';
  END IF;

  INSERT INTO public.invoicing_audit_log (entity_type, target_document_id, target_entity_id, action, actor_user_id, after_state)
  VALUES ('fiscal_rectifying', v_doc.id, v_doc.id, 'issue_fiscal_rectifying', p_actor_user_id,
    jsonb_build_object('document_number', v_doc.document_number, 'rectified', v_orig.document_number, 'total_cents', v_doc.total_cents));

  v_result := to_jsonb(v_doc);
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 AND p_request_hash IS NOT NULL THEN
    INSERT INTO public.invoicing_idempotency_keys (idempotency_key, operation, actor_user_id, request_hash, response_payload)
    VALUES (trim(p_idempotency_key), 'issue_fiscal_rectifying', p_actor_user_id, p_request_hash, v_result)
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

REVOKE ALL ON FUNCTION public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoicing_issue_fiscal_invoice(
  uuid, uuid, uuid, varchar, varchar, date, date, varchar, integer, text,
  bigint, bigint, bigint, bigint, jsonb, jsonb, jsonb, text, uuid, varchar, char
) TO service_role;

REVOKE ALL ON FUNCTION public.invoicing_issue_fiscal_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text, varchar, char
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoicing_issue_fiscal_rectifying_invoice(
  uuid, uuid, uuid, varchar, varchar, text, date, date, varchar, integer, text,
  bigint, bigint, bigint, jsonb, jsonb, jsonb, text, varchar, char
) TO service_role;

-- 12. RLS estricta (solo service_role) en todas las tablas invoicing_*
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'invoicing_issuer_profiles',
    'invoicing_house_profiles',
    'invoicing_fiscal_sequences',
    'invoicing_payments',
    'invoicing_documents',
    'invoicing_document_lines',
    'invoicing_booking_classifications',
    'invoicing_idempotency_keys',
    'invoicing_audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role;', t);
  END LOOP;
END;
$$;

-- 13. Bucket privado de Storage para PDFs fiscales reales
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('invoicing-pdfs-prod', 'invoicing-pdfs-prod', false, 5242880, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

COMMIT;
