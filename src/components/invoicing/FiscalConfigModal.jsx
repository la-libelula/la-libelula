import React, { useState, useEffect } from 'react';
import { X, Settings, Building2, Home, Sliders, AlertTriangle, Check } from 'lucide-react';
import { PRICING_MODES, INVOICE_FORMATS } from '../../utils/invoicingCalculator';

/**
 * Configuración fiscal y comercial persistente en STAGING (F2.3).
 * Conserva el diseño visual aprobado, logotipos y colores corporativos.
 * Utiliza exclusivamente datos fiscales ficticios; no emite facturas reales.
 */
const FiscalConfigModal = ({ isOpen, config, runtime, onSave, onClose }) => {
  const isProd = Boolean(runtime?.isProductionFiscal);
  const emissionEnabled = Boolean(runtime?.fiscalEmissionEnabled);
  const [draftConfig, setDraftConfig] = useState(() => ({
    issuer: { ...config.issuer },
    accommodations: {
      gredos: { ...config.accommodations.gredos },
      valles: { ...config.accommodations.valles }
    },
    defaults: { ...config.defaults }
  }));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (isOpen && config) {
      setDraftConfig({
        issuer: { ...config.issuer },
        accommodations: {
          gredos: { ...config.accommodations.gredos },
          valles: { ...config.accommodations.valles }
        },
        defaults: { ...config.defaults }
      });
      setSaveError('');
    }
  }, [isOpen, config]);

  if (!isOpen) return null;

  const inputStyle = {
    width: '100%',
    padding: '0.5rem 0.7rem',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--color-border)',
    fontSize: '0.84rem',
    backgroundColor: 'white',
    color: 'var(--color-text)'
  };

  const labelStyle = {
    display: 'block',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    marginBottom: '0.25rem'
  };

  const updateIssuer = (field, value) => {
    setDraftConfig((prev) => ({
      ...prev,
      issuer: { ...prev.issuer, [field]: value }
    }));
  };

  const updateHouse = (houseKey, field, value) => {
    setDraftConfig((prev) => ({
      ...prev,
      accommodations: {
        ...prev.accommodations,
        [houseKey]: { ...prev.accommodations[houseKey], [field]: value }
      }
    }));
  };

  const updateDefaults = (field, value) => {
    setDraftConfig((prev) => ({
      ...prev,
      defaults: { ...prev.defaults, [field]: value }
    }));
  };

  const handleApply = async () => {
    if (isSaving) return;
    setSaveError('');
    setIsSaving(true);
    try {
      await onSave(draftConfig);
      onClose();
    } catch (err) {
      setSaveError(err?.message || 'No se pudo guardar la configuración fiscal.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 31, 19, 0.65)',
        backdropFilter: 'blur(3px)',
        zIndex: 2000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem'
      }}
      onClick={onClose}
      data-testid="fiscal-config-modal"
    >
      <div
        style={{
          backgroundColor: 'var(--color-surface)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-premium)',
          width: '100%',
          maxWidth: '820px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '0.95rem 1.2rem',
            backgroundColor: 'var(--color-primary)',
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <Settings size={19} color="var(--color-accent)" />
            <div>
              <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700, color: 'white' }}>
                {isProd ? 'Configuración fiscal y comercial (PRODUCCIÓN)' : 'Configuración fiscal y comercial (STAGING)'}
              </h3>
              <div style={{ fontSize: '0.74rem', opacity: 0.85 }}>
                {isProd
                  ? emissionEnabled
                    ? 'Entorno fiscal real · Datos oficiales del titular (Modelo 036)'
                    : 'Datos reales del titular (Modelo 036) · Emisión fiscal desactivada'
                  : 'Persistente en entorno de pruebas · Datos ficticios · Sin emisión fiscal real'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar configuración"
            style={{
              background: 'rgba(255,255,255,0.15)',
              border: 'none',
              borderRadius: '50%',
              width: '32px',
              height: '32px',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Warning / Environment Notice */}
        <div
          style={{
            backgroundColor: isProd ? '#eff6ff' : '#fef3c7',
            borderBottom: isProd ? '1px solid #93c5fd' : '1px solid #f59e0b',
            color: isProd ? '#1e3a8a' : '#92400e',
            padding: '0.5rem 1.2rem',
            fontSize: '0.76rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0 }} />
          <span>
            {isProd
              ? emissionEnabled
                ? 'Entorno de PRODUCCIÓN con emisión fiscal activa. Verifica que todos los datos coinciden exactamente con tu Modelo 036.'
                : 'Entorno de PRODUCCIÓN (emisión fiscal desactivada). Introduce aquí los datos reales del titular según tu Modelo 036; no se activan series ni se emiten facturas al guardar.'
              : 'Entorno de pruebas (STAGING). Utiliza únicamente datos fiscales ficticios; no se emiten ni numeran facturas reales.'}
          </span>
        </div>

        {saveError && (
          <div
            role="alert"
            data-testid="fiscal-config-error"
            style={{
              backgroundColor: '#fef2f2',
              borderBottom: '1px solid #fca5a5',
              color: '#991b1b',
              padding: '0.55rem 1.2rem',
              fontSize: '0.78rem',
              fontWeight: 600
            }}
          >
            {saveError}
          </div>
        )}

        {/* Body */}
        <div style={{ padding: '1.15rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
          {/* 1. Datos fiscales del titular */}
          <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: 'var(--color-primary)', marginBottom: '0.75rem' }}>
              <Building2 size={16} /> {isProd ? 'Datos fiscales del titular emisor (Modelo 036)' : 'Datos fiscales del titular emisor (ficticios)'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.7rem' }}>
              <div>
                <label style={labelStyle}>Nombre o razón social</label>
                <input type="text" value={draftConfig.issuer.name} onChange={(e) => updateIssuer('name', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>NIF / CIF</label>
                <input type="text" value={draftConfig.issuer.taxId} onChange={(e) => updateIssuer('taxId', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Domicilio fiscal</label>
                <input type="text" value={draftConfig.issuer.address} onChange={(e) => updateIssuer('address', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Código postal</label>
                <input type="text" value={draftConfig.issuer.postalCode} onChange={(e) => updateIssuer('postalCode', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Localidad</label>
                <input type="text" value={draftConfig.issuer.city} onChange={(e) => updateIssuer('city', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Provincia</label>
                <input type="text" value={draftConfig.issuer.province} onChange={(e) => updateIssuer('province', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>País</label>
                <input type="text" value={draftConfig.issuer.country} onChange={(e) => updateIssuer('country', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Correo electrónico</label>
                <input type="email" value={draftConfig.issuer.email || ''} onChange={(e) => updateIssuer('email', e.target.value)} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Teléfono (opcional)</label>
                <input type="text" value={draftConfig.issuer.phone || ''} onChange={(e) => updateIssuer('phone', e.target.value)} style={inputStyle} />
              </div>
            </div>
          </div>

          {/* 2. Identidad comercial por alojamiento */}
          <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: 'var(--color-primary)', marginBottom: '0.75rem' }}>
              <Home size={16} /> Identidad comercial y series propuestas por alojamiento
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '0.85rem' }}>
              {['gredos', 'valles'].map((key) => {
                const acc = draftConfig.accommodations[key];
                return (
                  <div
                    key={key}
                    style={{
                      backgroundColor: acc.softBg,
                      border: `1px solid ${acc.primaryColor}33`,
                      borderLeft: `4px solid ${acc.primaryColor}`,
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.85rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.55rem'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <img
                        src={acc.logoPath}
                        alt={acc.commercialName}
                        data-testid={`config-logo-${key}`}
                        style={{
                          width: '50px',
                          height: '50px',
                          objectFit: 'contain',
                          borderRadius: '8px',
                          border: `1px solid ${acc.primaryColor}33`,
                          flexShrink: 0,
                          display: 'block'
                        }}
                      />
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.88rem', color: acc.primaryColor }}>
                          {acc.commercialName}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          Color corporativo: {key === 'gredos' ? 'Verde Gredos' : 'Marrón Valles'}
                        </div>
                      </div>
                    </div>
                    <div>
                      <label style={labelStyle}>Nombre comercial</label>
                      <input type="text" value={acc.commercialName} onChange={(e) => updateHouse(key, 'commercialName', e.target.value)} style={inputStyle} />
                    </div>
                    <div>
                      <label style={labelStyle}>Dirección del alojamiento (aparece en Detalle de la estancia)</label>
                      <textarea
                        rows={2}
                        data-testid={`config-address-${key}`}
                        value={acc.accommodationAddress || ''}
                        onChange={(e) => updateHouse(key, 'accommodationAddress', e.target.value)}
                        style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.35 }}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>Página web</label>
                      <input type="text" value={acc.website} readOnly style={{ ...inputStyle, backgroundColor: '#f8fafc', color: 'var(--color-text-muted)' }} />
                    </div>
                    <div>
                      <label style={labelStyle}>{isProd ? 'Serie fiscal definitiva (inactiva)' : 'Prefijo de serie propuesto (borradores)'}</label>
                      <input
                        type="text"
                        value={acc.seriesPrefix}
                        readOnly={isProd}
                        onChange={(e) => !isProd && updateHouse(key, 'seriesPrefix', e.target.value)}
                        style={isProd ? { ...inputStyle, backgroundColor: '#f8fafc', color: 'var(--color-text-muted)' } : inputStyle}
                      />
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', lineHeight: 1.35 }}>
                      Logotipo: {acc.logoNote}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 3. Valores predeterminados de simulación */}
          <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.95rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.88rem', color: 'var(--color-primary)', marginBottom: '0.75rem' }}>
              <Sliders size={16} /> {isProd ? 'Valores predeterminados de facturación' : 'Valores predeterminados de facturación (simulación)'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.7rem' }}>
              <div>
                <label style={labelStyle}>Esquema de series</label>
                <select value={draftConfig.defaults.seriesMode} onChange={(e) => updateDefaults('seriesMode', e.target.value)} style={inputStyle}>
                  <option value="separate">Series separadas (Gredos / Valles)</option>
                  <option value="shared">Serie única compartida</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Formato predeterminado</label>
                <select value={draftConfig.defaults.invoiceFormat || INVOICE_FORMATS.SIMPLIFIED} onChange={(e) => updateDefaults('invoiceFormat', e.target.value)} style={inputStyle}>
                  <option value={INVOICE_FORMATS.SIMPLIFIED}>Factura simplificada (recomendada hasta 3.000 €)</option>
                  <option value={INVOICE_FORMATS.COMPLETE}>Factura completa</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Criterio de importe</label>
                <select value={draftConfig.defaults.pricingMode} onChange={(e) => updateDefaults('pricingMode', e.target.value)} style={inputStyle}>
                  <option value={PRICING_MODES.VAT_INCLUDED}>IVA incluido</option>
                  <option value={PRICING_MODES.VAT_EXCLUDED}>IVA añadido (+ IVA)</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Tratamiento / IVA</label>
                <select value={draftConfig.defaults.taxOption} onChange={(e) => updateDefaults('taxOption', e.target.value)} style={inputStyle}>
                  <option value="10">Gravada — IVA 10 %</option>
                  <option value="21">Gravada — IVA 21 %</option>
                  <option value="0">Gravada — Tipo 0 %</option>
                  <option value="exempt">Operación exenta de IVA</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Límite factura simplificada</label>
                <select
                  value={String(draftConfig.defaults.simplifiedLimitEur || 3000)}
                  onChange={(e) => updateDefaults('simplifiedLimitEur', Number(e.target.value))}
                  style={inputStyle}
                >
                  <option value="3000">3.000 € IVA incluido (criterio vigente AEAT 17/12/2026)</option>
                  <option value="400">400 € IVA incluido (límite general reducido)</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Fecha de inicio de facturación (entrada)</label>
                <input
                  type="date"
                  data-testid="billing-start-date-input"
                  value={draftConfig.defaults.billingStartDate || '2026-12-01'}
                  onChange={(e) => updateDefaults('billingStartDate', e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginTop: '0.65rem' }}>
              {isProd
                ? 'Criterio fiscal AEAT (17/12/2026): factura simplificada predeterminada hasta 3.000 € IVA incluido (completa opcional o > 3.000 €), IVA 10 % en alquiler turístico ≤ 30 noches y exención automática > 30 noches sin servicios hoteleros, respetando fechas de devengo desde el 01/12/2026.'
                : 'Nota: entorno de pruebas con criterios AEAT (simplificada hasta 3.000 €, IVA 10 % ≤ 30 noches, exención > 30 noches sin servicios hoteleros).'}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '0.85rem 1.2rem',
            borderTop: '1px solid var(--color-border)',
            backgroundColor: 'var(--color-background)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '0.6rem'
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '0.55rem 1rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--color-border)',
              backgroundColor: 'white',
              color: 'var(--color-text)',
              fontWeight: 600,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={isSaving}
            data-testid="save-fiscal-config-btn"
            style={{
              padding: '0.55rem 1.1rem',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              backgroundColor: 'var(--color-primary)',
              color: 'white',
              fontWeight: 700,
              fontSize: '0.84rem',
              cursor: isSaving ? 'wait' : 'pointer',
              opacity: isSaving ? 0.75 : 1,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem'
            }}
          >
            <Check size={15} /> {isSaving ? 'Guardando...' : 'Guardar configuración'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default FiscalConfigModal;
