/**
 * Configuración de modo de ejecución en servidor para el módulo de facturación.
 * Separa estrictamente la emisión simulada (STAGING) de la emisión fiscal real (PRODUCCIÓN)
 * mediante variables de entorno controladas exclusivamente desde el servidor.
 */

export function getInvoicingRuntimeConfig() {
  const rawMode = String(process.env.INVOICING_ENVIRONMENT_MODE || 'staging_sim').trim().toLowerCase();
  const isProductionFiscal = rawMode === 'production_fiscal';

  // En producción la emisión real nace DESACTIVADA por defecto hasta activarla expresamente en servidor
  const fiscalEmissionEnabled = isProductionFiscal
    ? String(process.env.INVOICING_FISCAL_EMISSION_ENABLED || '').trim().toLowerCase() === 'true'
    : true;

  const pdfBucket =
    String(process.env.INVOICING_PDF_BUCKET || '').trim() ||
    (isProductionFiscal ? 'invoicing-pdfs-prod' : 'invoicing-pdfs-staging');

  return {
    environmentMode: isProductionFiscal ? 'production_fiscal' : 'staging_sim',
    isProductionFiscal,
    fiscalEmissionEnabled,
    pdfBucket,
    issuedStatus: isProductionFiscal ? 'issued' : 'simulated_issued',
    draftEnvironmentMode: isProductionFiscal ? 'production_draft' : 'staging_draft'
  };
}
