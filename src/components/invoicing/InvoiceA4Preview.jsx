import React from 'react';
import {
  INVOICE_KINDS,
  INVOICE_FORMATS,
  formatCurrencyES,
  formatDateES
} from '../../utils/invoicingCalculator';

function getDocumentHeading(invoiceKind, invoiceFormat) {
  const isSimplified = invoiceFormat === INVOICE_FORMATS.SIMPLIFIED;
  if (invoiceKind === INVOICE_KINDS.RECTIFYING) {
    return isSimplified ? 'FACTURA RECTIFICATIVA (SIMPLIFICADA)' : 'FACTURA RECTIFICATIVA';
  }
  if (invoiceKind === INVOICE_KINDS.ADVANCE) {
    return isSimplified ? 'FACTURA DE ANTICIPO (SIMPLIFICADA)' : 'FACTURA DE ANTICIPO';
  }
  if (invoiceKind === INVOICE_KINDS.FINAL) {
    return isSimplified ? 'FACTURA FINAL (SIMPLIFICADA)' : 'FACTURA FINAL';
  }
  return isSimplified ? 'FACTURA SIMPLIFICADA' : 'FACTURA';
}

/**
 * Plantilla profesional de factura simulada con proporciones A4 (F1-MEJ-010 a F1-MEJ-013).
 * No muestra comisiones de plataformas, ingresos netos ni jerga técnica interna.
 */
const InvoiceA4Preview = ({
  simRef,
  invoiceKind,
  invoiceFormat,
  issueDate,
  operationDate,
  accrualDate = '',
  checkIn,
  checkOut,
  nights,
  concept,
  exemptionReason,
  issuer,
  customer,
  accommodation,
  accommodationAddress = '',
  calc,
  isIssued = false,
  isFiscalReal = false,
  rectifiedDocumentNumber = '',
  rectifiedDocumentDate = '',
  rectificationMode = '',
  rectificationReason = '',
  substitutionTarget = null,
  fullStayTotal = null,
  priorAdvances = []
}) => {
  const isRectifying = invoiceKind === INVOICE_KINDS.RECTIFYING;
  const primary = accommodation?.primaryColor || '#1a3c28';
  const softBg = accommodation?.softBg || '#f8fafc';
  const commercialName = accommodation?.commercialName || 'Alojamiento Rural La Libélula';
  const resolvedAccommodationAddress = String(
    accommodationAddress || accommodation?.accommodationAddress || ''
  ).trim();
  const website = accommodation?.website || '';
  const logoPath = accommodation?.logoPath || '/Logos/Logo-Gredos.png';
  const thankYouText =
    accommodation?.thankYouText ||
    `Gracias por confiar en ${commercialName}. Esperamos volver a recibirles muy pronto.`;

  const docHeading = getDocumentHeading(invoiceKind, invoiceFormat);

  const customerLocation = [
    customer?.postalCode,
    customer?.city,
    customer?.province ? `(${customer.province})` : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div data-testid="invoice-sim-preview" className="inv-a4-sheet">
      {/* Marca obligatoria en simulación o borrador (omitida en factura fiscal real emitida) */}
      {!(isFiscalReal && isIssued) && (
        <div
          data-testid="a4-sim-banner"
          style={{
            textAlign: 'center',
            backgroundColor: '#fffbeb',
            border: '1.5px solid #f59e0b',
            color: '#92400e',
            fontWeight: 800,
            fontSize: '0.78rem',
            letterSpacing: '0.07em',
            padding: '0.45rem 0.65rem',
            borderRadius: '6px',
            marginBottom: '1.35rem'
          }}
        >
          {isIssued
            ? isRectifying
              ? 'FACTURA RECTIFICATIVA DE PRUEBA — SIN VALIDEZ FISCAL'
              : 'FACTURA DE PRUEBA — SIN VALIDEZ FISCAL'
            : isRectifying
              ? 'BORRADOR DE FACTURA RECTIFICATIVA — SIN VALIDEZ FISCAL'
              : isFiscalReal
                ? 'BORRADOR — SIN VALIDEZ FISCAL'
                : 'BORRADOR DE SIMULACIÓN — SIN VALIDEZ FISCAL'}
        </div>
      )}

      {/* Encabezado en 2 zonas (F1-MEJ-010 + F1-MEJ-011) */}
      <div
        className="inv-a4-header"
        style={{
          borderBottom: `3px solid ${primary}`,
          paddingBottom: '1.1rem',
          marginBottom: '1.3rem'
        }}
      >
        {/* Zona izquierda: logotipo 100x100 + nombre comercial + datos fiscales del titular */}
        <div className="inv-a4-left">
          <img
            src={logoPath}
            alt={commercialName}
            data-testid="a4-house-logo"
            className="inv-a4-logo"
            style={{
              border: `1px solid ${primary}33`
            }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: primary, lineHeight: 1.2 }}>
              {commercialName}
            </div>
            <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--color-text)', marginTop: '0.3rem' }}>
              {issuer?.name}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.18rem', lineHeight: 1.45 }}>
              <div>NIF: <strong style={{ color: 'var(--color-text)' }}>{issuer?.taxId}</strong></div>
              <div>
                {issuer?.address}, {issuer?.postalCode} {issuer?.city}
                {issuer?.province ? ` (${issuer.province})` : ''}
                {issuer?.country ? `, ${issuer.country}` : ''}
              </div>
              {issuer?.email && <div>{issuer.email}</div>}
            </div>
          </div>
        </div>

        {/* Zona derecha: título destacado + número simulado + fechas */}
        <div className="inv-a4-right">
          <div
            data-testid="a4-doc-heading"
            style={{
              fontSize: '1.3rem',
              fontWeight: 900,
              color: primary,
              letterSpacing: '0.05em',
              lineHeight: 1.15,
              marginBottom: '0.35rem'
            }}
          >
            {docHeading}
          </div>
          <div
            data-testid="a4-sim-ref"
            style={{
              fontSize: '0.98rem',
              fontWeight: 800,
              color: 'var(--color-text)',
              fontFamily: 'monospace',
              backgroundColor: softBg,
              border: `1px solid ${primary}33`,
              padding: '0.22rem 0.55rem',
              borderRadius: '6px',
              display: 'inline-block',
              marginBottom: '0.45rem'
            }}
          >
            {simRef}
          </div>
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: 1.55 }}>
            <div>
              Fecha de expedición: <strong style={{ color: 'var(--color-text)' }}>{formatDateES(issueDate)}</strong>
            </div>
            <div>
              Fecha de operación: <strong style={{ color: 'var(--color-text)' }}>{formatDateES(operationDate)}</strong>
            </div>
            {accrualDate && accrualDate !== operationDate && (
              <div>
                Fecha de devengo: <strong style={{ color: 'var(--color-text)' }}>{formatDateES(accrualDate)}</strong>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bloques Datos del cliente y Detalle de la estancia (F1-MEJ-012) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
          gap: '0.95rem',
          marginBottom: '1.35rem'
        }}
      >
        <div style={{ backgroundColor: softBg, border: `1px solid ${primary}26`, padding: '0.9rem 1rem', borderRadius: 'var(--radius-sm)' }}>
          <div style={{ fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', color: primary, letterSpacing: '0.06em', marginBottom: '0.38rem' }}>
            Datos del cliente
          </div>
          <div style={{ fontWeight: 700, fontSize: '0.93rem', color: 'var(--color-text)' }}>
            {customer?.name || 'Sin especificar'}
          </div>
          {customer?.taxId && (
            <div style={{ fontSize: '0.81rem', marginTop: '0.18rem', color: 'var(--color-text)' }}>
              NIF/NIE/CIF: <strong>{customer.taxId}</strong>
            </div>
          )}
          {customer?.address && (
            <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
              {customer.address}
            </div>
          )}
          {customerLocation && (
            <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
              {customerLocation}
              {customer?.country ? `, ${customer.country}` : ''}
            </div>
          )}
          {customer?.email && (
            <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
              {customer.email}
            </div>
          )}
        </div>

        <div style={{ backgroundColor: '#f8fafc', border: '1px solid var(--color-border)', padding: '0.9rem 1rem', borderRadius: 'var(--radius-sm)' }}>
          <div style={{ fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', color: primary, letterSpacing: '0.06em', marginBottom: '0.38rem' }}>
            Detalle de la estancia
          </div>
          <div style={{ fontWeight: 700, fontSize: '0.93rem', color: 'var(--color-text)' }}>{commercialName}</div>
          {resolvedAccommodationAddress && (
            <div
              data-testid="a4-accommodation-address"
              style={{
                fontSize: '0.79rem',
                color: 'var(--color-text-muted)',
                marginTop: '0.16rem',
                lineHeight: 1.38,
                whiteSpace: 'pre-line'
              }}
            >
              {resolvedAccommodationAddress}
            </div>
          )}
          <div style={{ fontSize: '0.81rem', marginTop: '0.24rem', color: 'var(--color-text)' }}>
            Estancia: <strong>{formatDateES(checkIn)}</strong> a <strong>{formatDateES(checkOut)}</strong> ({nights || 1} {Number(nights) === 1 ? 'noche' : 'noches'})
          </div>
        </div>
      </div>

      {/* Bloque de referencia a factura rectificada (F4.2) */}
      {isRectifying && (
        <div
          data-testid="a4-rectifying-box"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fca5a5',
            borderRadius: 'var(--radius-sm)',
            padding: '0.75rem 0.95rem',
            marginBottom: '1.1rem',
            fontSize: '0.8rem',
            lineHeight: 1.5
          }}
        >
          <div style={{ fontWeight: 800, color: '#991b1b' }}>
            Factura original rectificada: <span style={{ fontFamily: 'monospace' }}>{rectifiedDocumentNumber || '—'}</span>{' '}
            (emitida el {formatDateES(rectifiedDocumentDate)}) · Modalidad:{' '}
            {rectificationMode === 'substitution' ? 'Por sustitución' : 'Por diferencias'}
          </div>
          {rectificationReason && (
            <div style={{ color: 'var(--color-text)', marginTop: '0.2rem' }}>
              <strong>Motivo de rectificación:</strong> {rectificationReason}
            </div>
          )}
          {rectificationMode === 'substitution' && substitutionTarget && (
            <div style={{ color: 'var(--color-text)', marginTop: '0.2rem', fontSize: '0.78rem' }}>
              Nuevo importe sustituido: <strong className="inv-money">{formatCurrencyES(substitutionTarget.totalAmount)}</strong>{' '}
              (base {formatCurrencyES(substitutionTarget.taxBase)} + IVA {formatCurrencyES(substitutionTarget.vatAmount)}) · Diferencia neta aplicada:{' '}
              <strong className="inv-money">{formatCurrencyES(calc.totalAmount)}</strong>
            </div>
          )}
        </div>
      )}

      {/* Tabla de conceptos con contraste alto y columnas alineadas (F1-MEJ-012) */}
      <div style={{ overflowX: 'auto', marginBottom: '1.25rem', borderRadius: '6px', border: `1px solid ${primary}26` }}>
        <table className="inv-a4-table">
          <thead>
            <tr style={{ backgroundColor: primary, color: '#ffffff' }}>
              <th style={{ textAlign: 'left', padding: '0.68rem 0.7rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Concepto
              </th>
              <th style={{ textAlign: 'right', padding: '0.68rem 0.55rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                Cant.
              </th>
              <th style={{ textAlign: 'right', padding: '0.68rem 0.65rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                P. unit. (sin IVA)
              </th>
              <th style={{ textAlign: 'right', padding: '0.68rem 0.65rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                Base imponible
              </th>
              <th style={{ textAlign: 'right', padding: '0.68rem 0.65rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                IVA
              </th>
              <th style={{ textAlign: 'right', padding: '0.68rem 0.7rem', fontWeight: 700, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {Array.isArray(calc?.lines) && calc.lines.length > 1 ? (
              calc.lines.map((ln, idx) => {
                const lnExempt = ln.taxTreatment === 'exempt';
                const lnNotSubj = ln.taxTreatment === 'not_subject';
                return (
                  <tr key={ln.lineOrder || idx} style={{ backgroundColor: idx % 2 === 1 ? '#fafafa' : '#ffffff', borderTop: idx > 0 ? '1px solid var(--color-border)' : 'none' }}>
                    <td style={{ padding: '0.82rem 0.7rem', lineHeight: 1.45, color: 'var(--color-text)' }}>
                      <div style={{ fontWeight: 600 }}>{ln.concept}</div>
                      {(lnExempt || lnNotSubj) && ln.exemptionReason && (
                        <div style={{ fontSize: '0.75rem', color: '#92400e', marginTop: '0.25rem' }}>
                          {ln.exemptionReason}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', padding: '0.82rem 0.55rem', verticalAlign: 'top', color: 'var(--color-text-muted)' }}>
                      {ln.quantity || 1}
                    </td>
                    <td style={{ textAlign: 'right', padding: '0.82rem 0.65rem', verticalAlign: 'top' }}>
                      <span className="inv-money">{formatCurrencyES(ln.taxBase)}</span>
                    </td>
                    <td style={{ textAlign: 'right', padding: '0.82rem 0.65rem', verticalAlign: 'top', fontWeight: 600 }}>
                      <span className="inv-money">{formatCurrencyES(ln.taxBase)}</span>
                    </td>
                    <td style={{ textAlign: 'right', padding: '0.82rem 0.65rem', verticalAlign: 'top', whiteSpace: 'nowrap', color: 'var(--color-text-muted)' }}>
                      {lnExempt ? (
                        'Exenta'
                      ) : lnNotSubj ? (
                        'No sujeta'
                      ) : (
                        <>
                          {ln.vatRate} % (<strong className="inv-money" style={{ color: 'var(--color-text)' }}>{formatCurrencyES(ln.vatAmount)}</strong>)
                        </>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', padding: '0.82rem 0.7rem', verticalAlign: 'top', fontWeight: 800, color: primary }}>
                      <span className="inv-money">{formatCurrencyES(ln.totalAmount)}</span>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr style={{ backgroundColor: '#ffffff' }}>
                <td style={{ padding: '0.95rem 0.7rem', lineHeight: 1.5, color: 'var(--color-text)' }}>
                  <div style={{ fontWeight: 600 }}>{concept}</div>
                  {invoiceKind === INVOICE_KINDS.FINAL && calc.previouslyInvoicedAdvance > 0 && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.35rem', lineHeight: 1.5 }}>
                      {fullStayTotal ? (
                        <div>
                          Importe total de la estancia: <strong className="inv-money">{formatCurrencyES(fullStayTotal)}</strong>
                        </div>
                      ) : null}
                      {Array.isArray(priorAdvances) && priorAdvances.length > 0 ? (
                        priorAdvances.map((adv) => (
                          <div key={adv.id || adv.simNumber}>
                            Anticipo facturado <strong>{adv.simNumber}</strong> ({formatDateES(adv.issueDate)}):{' '}
                            <strong className="inv-money">-{formatCurrencyES(adv.netTotal)}</strong>
                            {adv.hasRectifications ? ' (neto tras rectificación)' : ''}
                          </div>
                        ))
                      ) : (
                        <div>
                          Descontado anticipo facturado anteriormente:{' '}
                          <strong className="inv-money">{formatCurrencyES(calc.previouslyInvoicedAdvance)}</strong>
                        </div>
                      )}
                    </div>
                  )}
                  {(calc.isExempt || calc.isNotSubject) && exemptionReason && (
                    <div style={{ fontSize: '0.77rem', color: '#92400e', marginTop: '0.32rem' }}>
                      {exemptionReason}
                    </div>
                  )}
                </td>
                <td style={{ textAlign: 'right', padding: '0.95rem 0.55rem', verticalAlign: 'top', color: 'var(--color-text-muted)' }}>
                  1
                </td>
                <td style={{ textAlign: 'right', padding: '0.95rem 0.65rem', verticalAlign: 'top' }}>
                  <span className="inv-money">{formatCurrencyES(calc.taxBase)}</span>
                </td>
                <td style={{ textAlign: 'right', padding: '0.95rem 0.65rem', verticalAlign: 'top', fontWeight: 600 }}>
                  <span className="inv-money">{formatCurrencyES(calc.taxBase)}</span>
                </td>
                <td style={{ textAlign: 'right', padding: '0.95rem 0.65rem', verticalAlign: 'top', whiteSpace: 'nowrap', color: 'var(--color-text-muted)' }}>
                  {calc.isExempt ? (
                    'Exenta'
                  ) : calc.isNotSubject ? (
                    'No sujeta'
                  ) : (
                    <>
                      {calc.vatRate} % (<strong className="inv-money" style={{ color: 'var(--color-text)' }}>{formatCurrencyES(calc.vatAmount)}</strong>)
                    </>
                  )}
                </td>
                <td style={{ textAlign: 'right', padding: '0.95rem 0.7rem', verticalAlign: 'top', fontWeight: 800, color: primary }}>
                  <span className="inv-money">{formatCurrencyES(calc.totalAmount)}</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Resumen económico con Total destacado en color corporativo y alto contraste (F1-MEJ-012) */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '1.5rem' }}>
        <div
          style={{
            width: '290px',
            maxWidth: '100%',
            border: `1px solid ${primary}33`,
            borderRadius: '8px',
            overflow: 'hidden',
            fontVariantNumeric: 'tabular-nums'
          }}
        >
          <div style={{ backgroundColor: softBg, padding: '0.75rem 1rem', fontSize: '0.86rem' }}>
            {Array.isArray(calc?.taxBreakdown) && calc.taxBreakdown.length > 1 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {calc.taxBreakdown.map((tb, idx) => (
                  <React.Fragment key={`${tb.taxTreatment}-${tb.vatRate}-${idx}`}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem' }}>
                      <span style={{ color: 'var(--color-text-muted)' }}>
                        Base ({tb.taxTreatment === 'exempt' ? 'Exenta' : tb.taxTreatment === 'not_subject' ? 'No sujeta' : `IVA ${tb.vatRate} %`})
                      </span>
                      <strong className="inv-money" style={{ color: 'var(--color-text)' }}>{formatCurrencyES(tb.taxBase)}</strong>
                    </div>
                    {tb.taxTreatment === 'taxable' && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>IVA ({tb.vatRate} %)</span>
                        <strong className="inv-money" style={{ color: 'var(--color-text)' }}>{formatCurrencyES(tb.vatAmount)}</strong>
                      </div>
                    )}
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.4rem' }}>
                  <span style={{ color: 'var(--color-text-muted)' }}>Base imponible</span>
                  <strong className="inv-money" style={{ color: 'var(--color-text)' }}>{formatCurrencyES(calc.taxBase)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem' }}>
                  <span style={{ color: 'var(--color-text-muted)' }}>
                    IVA ({calc.isExempt ? 'Exenta' : calc.isNotSubject ? 'No sujeta' : `${calc.vatRate} %`})
                  </span>
                  <strong className="inv-money" style={{ color: 'var(--color-text)' }}>{calc.vatLabel}</strong>
                </div>
              </>
            )}
          </div>
          <div
            data-testid="a4-total-box"
            style={{
              backgroundColor: primary,
              color: '#ffffff',
              padding: '0.8rem 1rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
              fontSize: '1.05rem',
              fontWeight: 800
            }}
          >
            <span>TOTAL FACTURA</span>
            <span className="inv-money">{formatCurrencyES(calc.totalAmount)}</span>
          </div>
        </div>
      </div>

      {/* Pie discreto y web del alojamiento (F1-MEJ-012 + F1-MEJ-013) */}
      <div
        data-testid="a4-footer"
        style={{
          borderTop: `1.5px solid ${primary}33`,
          paddingTop: '0.85rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          fontSize: '0.78rem',
          color: 'var(--color-text-muted)'
        }}
      >
        <span>{thankYouText}</span>
        {website && (
          <span data-testid="a4-website" style={{ fontWeight: 700, color: primary }}>
            {website.replace(/^https?:\/\//, '')}
          </span>
        )}
      </div>
    </div>
  );
};

export default InvoiceA4Preview;
