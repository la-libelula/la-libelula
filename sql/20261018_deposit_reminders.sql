-- ====================================================================
-- FASE T2.2: PROPUESTA DE TABLA public.deposit_reminders (NO EJECUTAR AÚN)
-- Registro persistente para recordatorios Bizum (24 horas)
-- Idempotencia estricta por clave primaria booking_id
-- ====================================================================

CREATE TABLE IF NOT EXISTS public.deposit_reminders (
    booking_id UUID PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
    house_id VARCHAR(50) NOT NULL,
    guest_name TEXT NOT NULL,
    check_in DATE NOT NULL,
    deposit_amount NUMERIC NOT NULL DEFAULT 50,
    booking_created_at TIMESTAMPTZ NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'sent' CHECK (status IN ('pending', 'sent', 'failed', 'uncertain')),
    attempts INTEGER NOT NULL DEFAULT 1,
    last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    sent_at TIMESTAMPTZ,
    error_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Índices de consulta y rendimiento
CREATE INDEX IF NOT EXISTS idx_deposit_reminders_status ON public.deposit_reminders(status);
CREATE INDEX IF NOT EXISTS idx_deposit_reminders_last_attempt ON public.deposit_reminders(last_attempt_at);

-- 1. Habilitar Row Level Security (RLS)
ALTER TABLE public.deposit_reminders ENABLE ROW LEVEL SECURITY;

-- 2. Revocar explícitamente todos los privilegios a PUBLIC, anon y authenticated
REVOKE ALL ON public.deposit_reminders FROM PUBLIC, anon, authenticated;

-- 3. Conceder explícitamente todos los permisos al rol de servidor backend (service_role)
GRANT ALL ON public.deposit_reminders TO service_role;

-- 4. Documentación en el catálogo de PostgreSQL
COMMENT ON TABLE public.deposit_reminders IS 'Registro persistente con control de concurrencia e idempotencia para recordatorios de Bizum a las 24 horas. Acceso exclusivo para el backend mediante service_role.';
