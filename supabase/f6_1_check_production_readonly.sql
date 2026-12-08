-- =============================================================================
-- F6.1.1 — Comprobación exclusivamente de SOLO LECTURA en PRODUCCIÓN
-- Proyecto objetivo: bclwefmdnjtrqitokmey
-- Contiene EXCLUSIVAMENTE consultas SELECT (sin escrituras ni cambios).
-- Devuelve un único objeto JSON con las 4 comprobaciones para copiar y pegar.
-- =============================================================================

SELECT jsonb_pretty(
  jsonb_build_object(
    'bookings_columns', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'column_name', column_name,
          'data_type', data_type,
          'is_nullable', is_nullable
        ) ORDER BY column_name
      ), '[]'::jsonb)
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'bookings'
    ),
    'authorized_admins', jsonb_build_object(
      'exists', EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'authorized_admins'
      ),
      'count', CASE
        WHEN EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'authorized_admins'
        ) THEN (SELECT count(*) FROM public.authorized_admins)
        ELSE 0
      END
    ),
    'existing_invoicing_tables', (
      SELECT COALESCE(jsonb_agg(table_name ORDER BY table_name), '[]'::jsonb)
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name LIKE 'invoicing_%'
    ),
    'storage_buckets', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'id', id,
          'public', public,
          'file_size_limit', file_size_limit,
          'allowed_mime_types', allowed_mime_types
        ) ORDER BY id
      ), '[]'::jsonb)
      FROM storage.buckets
    )
  )
) AS production_compatibility_report;
