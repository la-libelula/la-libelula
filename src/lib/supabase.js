import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

// Identificador del proyecto de Producción (estrictamente restringido en desarrollo local)
const PROD_PROJECT_REF = 'bclwefmdnjtrqitokmey';

// Detección de entorno local / desarrollo:
// - import.meta.env.DEV es true al ejecutar el servidor Vite de desarrollo local
// - Detección en navegador si el host es localhost o 127.0.0.1
const isLocalOrDev = Boolean(
    import.meta.env.DEV ||
    (typeof window !== 'undefined' && (
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.hostname === '0.0.0.0'
    ))
);

if (isLocalOrDev && supabaseUrl.includes(PROD_PROJECT_REF)) {
    console.error(
        `[SEGURIDAD C7.1] Conexión bloqueada: se ha detectado el endpoint de PRODUCCIÓN (${PROD_PROJECT_REF}) en un entorno local o de desarrollo. Operación abortada.`
    );
    throw new Error('Conexión a PRODUCCIÓN estrictamente prohibida en entorno de desarrollo/local.');
}

if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('Supabase credentials missing.');
}

export const supabase = createClient(
    supabaseUrl || 'https://placeholder.supabase.co',
    supabaseAnonKey || 'placeholder'
);
