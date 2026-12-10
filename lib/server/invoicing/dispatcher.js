import {
  verifyAuthorizedAdmin,
  getFiscalConfig,
  saveFiscalConfig
} from './configService.js';
import { getInvoicingBookings } from './bookingsService.js';
import { listDrafts, saveDraft, deleteDraft } from './draftsService.js';
import {
  listIssuedInvoices,
  issueTestInvoice,
  retryInvoicePdf,
  getInvoicePdfSignedUrl,
  buildInvoicesZip
} from './invoicesService.js';
import { listPayments, recordPayment } from './paymentsService.js';
import { setBookingClassification } from './bookingClassificationsService.js';
import { upsertBookingCustomer } from './bookingCustomersService.js';
import { getInvoicingRuntimeConfig } from './runtimeConfig.js';

const SUPPORTED_ACTIONS = new Set([
  'invoicing-config',
  'invoicing-bookings',
  'invoicing-booking-classification',
  'invoicing-booking-customer',
  'invoicing-drafts',
  'invoicing-invoices',
  'invoicing-invoice-pdf',
  'invoicing-invoices-zip',
  'invoicing-payments'
]);

export async function handleInvoicingAction(req, res, { checkAuth, getSupabase }) {
  if (typeof res?.setHeader === 'function') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const action = req.query?.action || '';

  if (!SUPPORTED_ACTIONS.has(action)) {
    return res.status(404).json({ ok: false, error: `Acción de facturación no soportada: "${action}".` });
  }

  if (action === 'invoicing-bookings' && req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET.' });
  }

  if (action === 'invoicing-config' && req.method !== 'GET' && req.method !== 'PUT') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET o PUT.' });
  }

  if (
    (action === 'invoicing-invoices' ||
      action === 'invoicing-invoice-pdf' ||
      action === 'invoicing-payments') &&
    req.method !== 'GET' &&
    req.method !== 'POST'
  ) {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET o POST.' });
  }

  if (action === 'invoicing-invoices-zip' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar POST.' });
  }

  if (action === 'invoicing-booking-classification' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar POST.' });
  }

  if (action === 'invoicing-booking-customer' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar POST.' });
  }

  if (
    action === 'invoicing-drafts' &&
    req.method !== 'GET' &&
    req.method !== 'POST' &&
    req.method !== 'PUT' &&
    req.method !== 'DELETE'
  ) {
    return res.status(405).json({ ok: false, error: 'Método no permitido. Utilizar GET, POST, PUT o DELETE.' });
  }

  // Capa 1: JWT Supabase Auth + APP_ALLOWED_USER_IDS
  const authResult = await checkAuth(req);
  if (!authResult || authResult.status !== 200) {
    return res.status(authResult?.status || 401).json({
      ok: false,
      error: authResult?.error || 'No autorizado para acceder a facturación.'
    });
  }

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    console.error('[invoicing-config] Error cliente Supabase:', err?.message);
    return res.status(500).json({ ok: false, error: 'Error de configuración en el servidor.' });
  }

  // Capa 2: verificación estricta en public.authorized_admins (F2-DIS-REV-005)
  try {
    const isAdmin = await verifyAuthorizedAdmin(supabase, authResult.user?.id);
    if (!isAdmin) {
      return res.status(403).json({
        ok: false,
        code: 'ADMIN_AUTHORIZATION_MISMATCH',
        error: 'Usuario no autorizado en el registro de administradores.'
      });
    }
  } catch (err) {
    console.error('[invoicing-config] Error verificando authorized_admins:', err?.message);
    return res.status(500).json({ ok: false, error: 'No se pudo verificar la autorización administrativa.' });
  }

  if (action === 'invoicing-bookings') {
    try {
      const result = await getInvoicingBookings(supabase, authResult.user?.id);
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      console.error('[invoicing-bookings] Error en GET:', err?.message);
      return res.status(500).json({
        ok: false,
        error: err?.message || 'No se pudieron cargar las reservas desde STAGING.'
      });
    }
  }

  if (action === 'invoicing-booking-classification') {
    try {
      const result = await setBookingClassification(supabase, req.body, authResult.user?.id);
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      const status = [400, 403, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
      console.error('[invoicing-booking-classification] Error en POST:', err?.message);
      return res.status(status).json({
        ok: false,
        code: err?.code || undefined,
        error: err?.message || 'No se pudo actualizar la clasificación de la reserva.'
      });
    }
  }

  if (action === 'invoicing-booking-customer') {
    try {
      const result = await upsertBookingCustomer(supabase, req.body, authResult.user?.id);
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      const status = [400, 403, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
      console.error('[invoicing-booking-customer] Error en POST:', err?.message);
      return res.status(status).json({
        ok: false,
        code: err?.code || undefined,
        error: err?.message || 'No se pudieron guardar los datos fiscales del cliente.'
      });
    }
  }

  if (action === 'invoicing-drafts') {
    if (req.method === 'GET') {
      try {
        const drafts = await listDrafts(supabase);
        return res.status(200).json({ ok: true, drafts });
      } catch (err) {
        console.error('[invoicing-drafts] Error en GET:', err?.message);
        return res.status(500).json({
          ok: false,
          error: err?.message || 'No se pudieron cargar los borradores desde STAGING.'
        });
      }
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      try {
        const { draft, created } = await saveDraft(supabase, req.body, authResult.user?.id);
        return res.status(created ? 201 : 200).json({ ok: true, draft, created });
      } catch (err) {
        const status = [400, 403, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-drafts] Error en SAVE:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudo guardar el borrador en STAGING.'
        });
      }
    }

    if (req.method === 'DELETE') {
      try {
        const draftId = req.query?.id || req.body?.id || '';
        const result = await deleteDraft(supabase, draftId, authResult.user?.id);
        return res.status(200).json({ ok: true, ...result });
      } catch (err) {
        const status = [400, 403, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-drafts] Error en DELETE:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudo eliminar el borrador en STAGING.'
        });
      }
    }
  }

  if (action === 'invoicing-invoices') {
    if (req.method === 'GET') {
      try {
        const invoices = await listIssuedInvoices(supabase);
        return res.status(200).json({ ok: true, invoices });
      } catch (err) {
        console.error('[invoicing-invoices] Error en GET:', err?.message);
        return res.status(500).json({
          ok: false,
          error: err?.message || 'No se pudieron cargar las facturas de prueba de STAGING.'
        });
      }
    }

    if (req.method === 'POST') {
      try {
        const result = await issueTestInvoice(supabase, req.body, authResult.user?.id);
        return res.status(201).json({ ok: true, ...result });
      } catch (err) {
        const status = [400, 403, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-invoices] Error en POST:', err?.message);
        return res.status(status).json({
          ok: false,
          code: err?.code || undefined,
          error: err?.message || 'No se pudo confirmar la factura.'
        });
      }
    }
  }

  if (action === 'invoicing-invoice-pdf') {
    if (req.method === 'GET') {
      try {
        const docId = req.query?.id || '';
        const download = req.query?.download === '1' || req.query?.download === 'true';
        const result = await getInvoicePdfSignedUrl(supabase, docId, { download });
        return res.status(200).json({ ok: true, ...result });
      } catch (err) {
        const status = [400, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-invoice-pdf] Error en GET:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudo obtener el enlace temporal del PDF.'
        });
      }
    }

    if (req.method === 'POST') {
      try {
        const docId = req.query?.id || req.body?.id || '';
        const result = await retryInvoicePdf(supabase, docId, authResult.user?.id);
        return res.status(200).json({ ok: true, ...result });
      } catch (err) {
        const status = [400, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-invoice-pdf] Error en POST:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudo reintentar la generación del PDF.'
        });
      }
    }
  }

  if (action === 'invoicing-payments') {
    if (req.method === 'GET') {
      try {
        const bookingId = req.query?.bookingId || null;
        const payments = await listPayments(supabase, bookingId);
        return res.status(200).json({ ok: true, payments });
      } catch (err) {
        const status = err?.statusCode === 400 ? 400 : 500;
        console.error('[invoicing-payments] Error en GET:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudieron cargar los cobros.'
        });
      }
    }

    if (req.method === 'POST') {
      try {
        const payment = await recordPayment(supabase, req.body, authResult.user?.id);
        return res.status(201).json({ ok: true, payment });
      } catch (err) {
        const status = [400, 404, 409].includes(err?.statusCode) ? err.statusCode : 500;
        console.error('[invoicing-payments] Error en POST:', err?.message);
        return res.status(status).json({
          ok: false,
          error: err?.message || 'No se pudo registrar el cobro.'
        });
      }
    }
  }

  if (action === 'invoicing-invoices-zip') {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const extraFiles = Array.isArray(req.body?.extraFiles) ? req.body.extraFiles : [];
      const zipName = typeof req.body?.zipName === 'string' ? req.body.zipName : '';
      const { buffer, filename } = await buildInvoicesZip(supabase, ids, authResult.user?.id, {
        extraFiles,
        zipName
      });
      if (typeof res?.setHeader === 'function') {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
      }
      return res.status(200).send(buffer);
    } catch (err) {
      const status = [400, 403, 404, 409, 413].includes(err?.statusCode) ? err.statusCode : 500;
      console.error('[invoicing-invoices-zip] Error en POST:', err?.message);
      return res.status(status).json({
        ok: false,
        error: err?.message || 'No se pudo generar el archivo ZIP de facturas.'
      });
    }
  }

  if (req.method === 'GET') {
    try {
      const config = await getFiscalConfig(supabase);
      const runtime = getInvoicingRuntimeConfig();
      return res.status(200).json({ ok: true, config, runtime });
    } catch (err) {
      console.error('[invoicing-config] Error en GET:', err?.message);
      return res.status(500).json({
        ok: false,
        error: err?.message || 'No se pudo cargar la configuración fiscal.'
      });
    }
  }

  if (req.method === 'PUT') {
    try {
      const config = await saveFiscalConfig(supabase, req.body, authResult.user?.id);
      return res.status(200).json({ ok: true, config });
    } catch (err) {
      const status = err?.statusCode === 400 ? 400 : 500;
      console.error('[invoicing-config] Error en PUT:', err?.message);
      return res.status(status).json({
        ok: false,
        error: err?.message || 'No se pudo guardar la configuración fiscal.'
      });
    }
  }
}
