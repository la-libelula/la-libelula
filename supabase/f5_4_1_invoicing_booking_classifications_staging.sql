-- =============================================================================
-- F5.4.1 — Clasificación administrativa de reservas pendientes (STAGING)
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Objetivo:
--   Guardar de forma persistente y auditable las clasificaciones de reservas
--   pendientes de facturar ("deferred" / "non_billable" / "normal"), sin alterar
--   la tabla bookings, los cobros ni los documentos fiscales emitidos.
-- =============================================================================

BEGIN;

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

CREATE INDEX IF NOT EXISTS idx_invoicing_booking_classifications_status
  ON public.invoicing_booking_classifications (classification);

ALTER TABLE public.invoicing_booking_classifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.invoicing_booking_classifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.invoicing_booking_classifications TO service_role;

COMMIT;
