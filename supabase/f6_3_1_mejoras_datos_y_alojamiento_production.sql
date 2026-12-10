-- =============================================================================
-- F6.3.1 (MEJ-01 + MEJ-04) — SQL incremental para PRODUCCIÓN
-- Proyecto objetivo: bclwefmdnjtrqitokmey
-- Script idempotente y transaccional.
--   - MEJ-01: crea tabla auxiliar public.invoicing_booking_customers vinculada
--     a bookings(id) ON DELETE CASCADE, con RLS estricta y acceso exclusivo
--     para service_role (sin modificar public.bookings ni documentos emitidos).
--   - MEJ-04: añade columna address_text en public.invoicing_house_profiles y
--     establece las direcciones iniciales de Gredos y Valles si están vacías.
--   - NO activa series fiscales ni modifica reservas ni facturas existentes.
-- =============================================================================

BEGIN;

-- 1. MEJ-01: Datos fiscales de cliente guardados por reserva (independientes de borradores)
CREATE TABLE IF NOT EXISTS public.invoicing_booking_customers (
  booking_id uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  customer_name text NOT NULL DEFAULT '',
  tax_id varchar(40) NOT NULL DEFAULT '',
  address_line text NOT NULL DEFAULT '',
  postal_code varchar(20) NOT NULL DEFAULT '',
  city varchar(120) NOT NULL DEFAULT '',
  province varchar(120) NOT NULL DEFAULT '',
  country varchar(80) NOT NULL DEFAULT 'España',
  email varchar(180) NOT NULL DEFAULT '',
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.invoicing_booking_customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.invoicing_booking_customers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.invoicing_booking_customers TO service_role;

-- 2. MEJ-04: Dirección completa del alojamiento en perfiles de casa (editable en Configuración fiscal)
ALTER TABLE public.invoicing_house_profiles
  ADD COLUMN IF NOT EXISTS address_text text NOT NULL DEFAULT '';

UPDATE public.invoicing_house_profiles
SET address_text = E'Calle Las Eras, 5\n05635 Navarredonda de Gredos (Ávila), España.',
    updated_at = now()
WHERE house_id = 'gredos' AND coalesce(trim(address_text), '') = '';

UPDATE public.invoicing_house_profiles
SET address_text = E'Calle Palomera, 4\n19225 Puebla de Valles (Guadalajara), España.',
    updated_at = now()
WHERE house_id = 'valles' AND coalesce(trim(address_text), '') = '';

COMMIT;
