-- ============================================================================
-- F3.1.1 — Corrección de restricción heredada de F2 sobre issued_at_date
-- Entorno exclusivo: STAGING (aquiykjhefvxoockgrmp)
-- Script idempotente y transaccional. Conserva intacto el borrador existente
-- y mantiene íntegras las restricciones económicas, fiscales y de numeración.
-- ============================================================================

BEGIN;

-- 1. Eliminar únicamente la restricción heredada de F2 que forzaba issued_at_date IS NULL
ALTER TABLE public.invoicing_documents
  DROP CONSTRAINT IF EXISTS invoicing_documents_issued_at_date_check;

-- 2. Reemplazar por restricción coherente para F3.1:
--    - En 'draft': issued_at_date debe ser NULL.
--    - En 'simulated_issued': issued_at_date es obligatorio y >= 2024-01-01.
ALTER TABLE public.invoicing_documents
  ADD CONSTRAINT invoicing_documents_issued_at_date_check
    CHECK (
      (status = 'draft' AND issued_at_date IS NULL)
      OR
      (status = 'simulated_issued' AND issued_at_date IS NOT NULL AND issued_at_date >= DATE '2024-01-01')
    );

COMMIT;

-- 3. Verificación inmediata de todas las restricciones CHECK vigentes en public.invoicing_documents
SELECT
  conname AS constraint_name,
  pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.invoicing_documents'::regclass
  AND contype = 'c'
ORDER BY conname;
