import { getInvoicingRuntimeConfig } from './runtimeConfig.js';

const VALID_TAX_OPTIONS = new Set(['10', '21', '0', 'exempt']);
export const DEFAULT_BILLING_START_DATE = '2026-12-01';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_ACCOMMODATION_ADDRESSES = {
  gredos: 'Calle Las Eras, 5\n05635 Navarredonda de Gredos (Ávila), España.',
  valles: 'Calle Palomera, 4\n19225 Puebla de Valles (Guadalajara), España.'
};

const HOUSE_UI_META = {
  gredos: {
    id: 'gredos',
    commercialName: 'La Libélula de Gredos',
    accommodationAddress: DEFAULT_ACCOMMODATION_ADDRESSES.gredos,
    website: 'https://www.lalibeluladegredos.com',
    primaryColor: '#1a3c28',
    accentColor: '#2f6845',
    softBg: '#f0fdf4',
    logoPath: '/Logos/Logo-Gredos.png',
    logoNote: 'Logotipo original de La Libélula de Gredos (/Logos/Logo-Gredos.png).',
    seriesPrefix: 'GR',
    thankYouText: 'Gracias por confiar en La Libélula de Gredos. Esperamos volver a recibirles muy pronto.'
  },
  valles: {
    id: 'valles',
    commercialName: 'La Libélula de Valles',
    accommodationAddress: DEFAULT_ACCOMMODATION_ADDRESSES.valles,
    website: 'https://www.lalibeluladevalles.com',
    primaryColor: '#8b5a2b',
    accentColor: '#6b4423',
    softBg: '#fdf8f3',
    logoPath: '/Logos/logo-valles.png',
    logoNote: 'Logotipo original de La Libélula de Valles (/Logos/logo-valles.png).',
    seriesPrefix: 'VA',
    thankYouText: 'Gracias por confiar en La Libélula de Valles. Esperamos volver a recibirles muy pronto.'
  }
};

function dbTaxToUiOption(treatment, vatBps) {
  if (treatment === 'exempt') return 'exempt';
  if (treatment === 'taxable_zero' || Number(vatBps) === 0) return '0';
  if (Number(vatBps) === 2100) return '21';
  return '10';
}

function uiOptionToDbTax(taxOption) {
  switch (String(taxOption || '10')) {
    case 'exempt':
      return { default_tax_treatment: 'exempt', default_vat_rate_bps: 0 };
    case '0':
      return { default_tax_treatment: 'taxable_zero', default_vat_rate_bps: 0 };
    case '21':
      return { default_tax_treatment: 'taxable', default_vat_rate_bps: 2100 };
    case '10':
    default:
      return { default_tax_treatment: 'taxable', default_vat_rate_bps: 1000 };
  }
}

function dbCountryToUi(code) {
  const c = String(code || 'ES').trim().toUpperCase();
  return c === 'ES' ? 'España' : c;
}

function uiCountryToDb(country) {
  const c = String(country || 'ES').trim();
  if (!c || c.toLowerCase() === 'españa' || c.toLowerCase() === 'espana') return 'ES';
  return c.slice(0, 2).toUpperCase();
}

export function mapDbToFiscalConfig(issuerRow, houseRows) {
  const runtime = getInvoicingRuntimeConfig();
  const byHouse = new Map((houseRows || []).map((r) => [r.house_id, r]));

  const buildHouse = (key) => {
    const base = HOUSE_UI_META[key];
    const row = byHouse.get(key);
    return {
      ...base,
      profileId: row?.id || null,
      version: row?.version || 1,
      commercialName: row?.commercial_name || base.commercialName,
      accommodationAddress:
        typeof row?.address_text === 'string' && row.address_text.trim()
          ? row.address_text.trim()
          : base.accommodationAddress,
      logoPath: row?.logo_path || base.logoPath,
      seriesPrefix: row?.series_prefix || base.seriesPrefix,
      conceptTemplate: row?.default_concept_template || '',
      footerNotes: row?.footer_notes || '',
      website: base.website,
      thankYouText: base.thankYouText
    };
  };

  return {
    issuer: {
      id: issuerRow?.id || null,
      issuerEntityId: issuerRow?.issuer_entity_id || null,
      version: issuerRow?.version || 1,
      name: issuerRow?.legal_name || '',
      taxId: issuerRow?.tax_id || '',
      address: issuerRow?.address_line || '',
      postalCode: issuerRow?.postal_code || '',
      city: issuerRow?.city || '',
      province: issuerRow?.province || '',
      country: dbCountryToUi(issuerRow?.country_code),
      email: issuerRow?.email || '',
      phone: issuerRow?.phone || ''
    },
    accommodations: {
      gredos: buildHouse('gredos'),
      valles: buildHouse('valles')
    },
    defaults: {
      seriesMode: 'separate',
      seriesShared: 'SIM-2026',
      invoiceFormat: issuerRow?.default_invoice_format === 'complete' ? 'complete' : 'simplified',
      pricingMode: issuerRow?.default_pricing_mode === 'vat_excluded' ? 'vat_excluded' : 'vat_included',
      taxOption: dbTaxToUiOption(issuerRow?.default_tax_treatment, issuerRow?.default_vat_rate_bps),
      simplifiedLimitEur:
        Number(issuerRow?.simplified_limit_cents) === 40000 ? 400 : 3000,
      billingStartDate:
        issuerRow?.billing_start_date && DATE_RE.test(String(issuerRow.billing_start_date).slice(0, 10))
          ? String(issuerRow.billing_start_date).slice(0, 10)
          : DEFAULT_BILLING_START_DATE
    },
    meta: {
      source: runtime.environmentMode,
      issuerConfigured: Boolean(issuerRow?.id && issuerRow?.legal_name && issuerRow?.tax_id),
      updatedAt: issuerRow?.updated_at || null
    }
  };
}

export async function verifyAuthorizedAdmin(supabase, userId) {
  if (!userId) return false;
  const { data, error } = await supabase
    .from('authorized_admins')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error('No se pudo verificar la autorización administrativa en base de datos.');
  }
  return Boolean(data?.user_id);
}

export async function getFiscalConfig(supabase) {
  const { data: issuerRow, error: issuerErr } = await supabase
    .from('invoicing_issuer_profiles')
    .select('*')
    .eq('is_active', true)
    .maybeSingle();

  if (issuerErr) {
    throw new Error(`Error al leer perfil del emisor: ${issuerErr.message}`);
  }

  const { data: houseRows, error: housesErr } = await supabase
    .from('invoicing_house_profiles')
    .select('*')
    .in('house_id', ['gredos', 'valles']);

  if (housesErr) {
    throw new Error(`Error al leer perfiles de alojamiento: ${housesErr.message}`);
  }

  return mapDbToFiscalConfig(issuerRow || null, houseRows || []);
}

export function validateFiscalConfigPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return 'Cuerpo de solicitud inválido.';
  }
  const issuer = payload.issuer;
  const accs = payload.accommodations;
  const defaults = payload.defaults || {};

  if (!issuer || typeof issuer !== 'object') {
    return 'Faltan los datos fiscales del titular emisor.';
  }

  const requiredIssuer = [
    ['name', 'Nombre o razón social'],
    ['taxId', 'NIF / CIF'],
    ['address', 'Domicilio fiscal'],
    ['postalCode', 'Código postal'],
    ['city', 'Localidad'],
    ['province', 'Provincia']
  ];
  for (const [key, label] of requiredIssuer) {
    if (typeof issuer[key] !== 'string' || issuer[key].trim().length < 2) {
      return `El campo "${label}" es obligatorio (mínimo 2 caracteres).`;
    }
  }

  if (defaults.taxOption && !VALID_TAX_OPTIONS.has(String(defaults.taxOption))) {
    return 'Tratamiento fiscal / tipo de IVA no válido.';
  }

  if (
    defaults.billingStartDate !== undefined &&
    defaults.billingStartDate !== null &&
    String(defaults.billingStartDate).trim() !== '' &&
    !DATE_RE.test(String(defaults.billingStartDate).trim())
  ) {
    return 'La fecha de inicio de facturación debe tener formato AAAA-MM-DD.';
  }

  if (!accs || typeof accs !== 'object' || !accs.gredos || !accs.valles) {
    return 'Faltan los perfiles comerciales de Gredos y Valles.';
  }

  for (const houseKey of ['gredos', 'valles']) {
    const h = accs[houseKey];
    if (typeof h.commercialName !== 'string' || h.commercialName.trim().length < 2) {
      return `El nombre comercial de ${houseKey} es obligatorio.`;
    }
    if (typeof h.seriesPrefix !== 'string' || h.seriesPrefix.trim().length < 1 || h.seriesPrefix.trim().length > 16) {
      return `El prefijo de serie de ${houseKey} debe tener entre 1 y 16 caracteres.`;
    }
  }

  return null;
}

export async function saveFiscalConfig(supabase, payload, actorUserId) {
  const validationError = validateFiscalConfigPayload(payload);
  if (validationError) {
    const err = new Error(validationError);
    err.statusCode = 400;
    throw err;
  }

  const { data: currentIssuer, error: curErr } = await supabase
    .from('invoicing_issuer_profiles')
    .select('*')
    .eq('is_active', true)
    .maybeSingle();

  if (curErr) {
    throw new Error(`Error al consultar el perfil fiscal del emisor: ${curErr.message}`);
  }

  const runtime = getInvoicingRuntimeConfig();
  const { data: currentHouses, error: curHousesErr } = await supabase
    .from('invoicing_house_profiles')
    .select('*')
    .in('house_id', ['gredos', 'valles']);

  if (curHousesErr) {
    throw new Error('No se pudieron cargar los perfiles de alojamiento actuales.');
  }

  const nowIso = new Date().toISOString();
  const dbTax = uiOptionToDbTax(payload.defaults?.taxOption);
  const pricingMode =
    payload.defaults?.pricingMode === 'vat_excluded' ? 'vat_excluded' : 'vat_included';
  const simplifiedLimitCents =
    Number(payload.defaults?.simplifiedLimitEur) === 400 ? 40000 : 300000;
  const defaultInvoiceFormat =
    payload.defaults?.invoiceFormat === 'complete' ? 'complete' : 'simplified';
  const rawBillingStart = String(payload.defaults?.billingStartDate || '').trim();
  const billingStartDate = DATE_RE.test(rawBillingStart)
    ? rawBillingStart
    : (currentIssuer?.billing_start_date && DATE_RE.test(String(currentIssuer.billing_start_date).slice(0, 10))
        ? String(currentIssuer.billing_start_date).slice(0, 10)
        : DEFAULT_BILLING_START_DATE);

  let updatedIssuer = null;
  if (runtime.isProductionFiscal) {
    const prodIssuerFields = {
      legal_name: payload.issuer.name.trim(),
      tax_id: payload.issuer.taxId.trim(),
      address_line: payload.issuer.address.trim(),
      postal_code: payload.issuer.postalCode.trim(),
      city: payload.issuer.city.trim(),
      province: payload.issuer.province.trim(),
      country_code: uiCountryToDb(payload.issuer.country),
      email: typeof payload.issuer.email === 'string' && payload.issuer.email.trim() ? payload.issuer.email.trim() : null,
      phone: typeof payload.issuer.phone === 'string' && payload.issuer.phone.trim() ? payload.issuer.phone.trim() : (currentIssuer?.phone || null),
      default_vat_rate_bps: dbTax.default_vat_rate_bps,
      default_pricing_mode: pricingMode,
      default_invoice_format: defaultInvoiceFormat,
      simplified_limit_cents: simplifiedLimitCents,
      billing_start_date: billingStartDate,
      updated_by: actorUserId || null,
      updated_at: nowIso
    };

    if (currentIssuer?.id) {
      const { data: updIssuer, error: updIssuerErr } = await supabase
        .from('invoicing_issuer_profiles')
        .update(prodIssuerFields)
        .eq('id', currentIssuer.id)
        .select('*')
        .single();

      if (updIssuerErr) {
        throw new Error(`No se pudo guardar el perfil del emisor: ${updIssuerErr.message}`);
      }
      updatedIssuer = updIssuer;
    } else {
      const { data: insIssuer, error: insIssuerErr } = await supabase
        .from('invoicing_issuer_profiles')
        .insert({
          ...prodIssuerFields,
          is_active: true,
          created_at: nowIso
        })
        .select('*')
        .single();

      if (insIssuerErr) {
        throw new Error(`No se pudo crear el perfil fiscal del emisor: ${insIssuerErr.message}`);
      }
      updatedIssuer = insIssuer;
    }
  } else {
    const nextIssuerVersion = (currentIssuer?.version || 0) + 1;
    const stagingIssuerFields = {
      legal_name: payload.issuer.name.trim(),
      tax_id: payload.issuer.taxId.trim(),
      address_line: payload.issuer.address.trim(),
      postal_code: payload.issuer.postalCode.trim(),
      city: payload.issuer.city.trim(),
      province: payload.issuer.province.trim(),
      country_code: uiCountryToDb(payload.issuer.country),
      email: typeof payload.issuer.email === 'string' ? payload.issuer.email.trim() : null,
      phone: typeof payload.issuer.phone === 'string' ? payload.issuer.phone.trim() : (currentIssuer?.phone || null),
      default_tax_treatment: dbTax.default_tax_treatment,
      default_vat_rate_bps: dbTax.default_vat_rate_bps,
      simplified_limit_cents: simplifiedLimitCents,
      version: nextIssuerVersion,
      updated_at: nowIso
    };

    if (currentIssuer?.id) {
      const { data: updIssuer, error: updIssuerErr } = await supabase
        .from('invoicing_issuer_profiles')
        .update(stagingIssuerFields)
        .eq('id', currentIssuer.id)
        .select('*')
        .single();

      if (updIssuerErr) {
        throw new Error(`No se pudo guardar el perfil del emisor: ${updIssuerErr.message}`);
      }
      updatedIssuer = updIssuer;
    } else {
      const { data: insIssuer, error: insIssuerErr } = await supabase
        .from('invoicing_issuer_profiles')
        .insert({
          ...stagingIssuerFields,
          is_active: true,
          created_at: nowIso
        })
        .select('*')
        .single();

      if (insIssuerErr) {
        throw new Error(`No se pudo crear el perfil fiscal del emisor: ${insIssuerErr.message}`);
      }
      updatedIssuer = insIssuer;
    }
  }

  const curHouseMap = new Map((currentHouses || []).map((r) => [r.house_id, r]));
  const updatedHouses = [];

  for (const houseKey of ['gredos', 'valles']) {
    const incoming = payload.accommodations[houseKey];
    const existing = curHouseMap.get(houseKey);
    const baseMeta = HOUSE_UI_META[houseKey];

    if (runtime.isProductionFiscal) {
      const incomingAddress =
        typeof incoming.accommodationAddress === 'string' && incoming.accommodationAddress.trim()
          ? incoming.accommodationAddress.trim().slice(0, 400)
          : (existing?.address_text || baseMeta.accommodationAddress);
      const prodHouseFields = {
        house_id: houseKey,
        commercial_name: incoming.commercialName.trim(),
        series_prefix: existing?.series_prefix || baseMeta.seriesPrefix,
        rectifying_series_prefix: existing?.rectifying_series_prefix || (houseKey === 'valles' ? 'R-VA' : 'R-GR'),
        default_vat_rate_bps: dbTax.default_vat_rate_bps,
        address_text: incomingAddress,
        updated_at: nowIso
      };
      const { data: savedH, error: savedHErr } = await supabase
        .from('invoicing_house_profiles')
        .upsert(prodHouseFields, { onConflict: 'house_id' })
        .select('*')
        .single();
      if (savedHErr) {
        throw new Error(`No se pudo guardar el perfil de ${houseKey}: ${savedHErr.message}`);
      }
      updatedHouses.push(savedH);
      continue;
    }

    const houseFields = {
      issuer_profile_id: updatedIssuer.id,
      commercial_name: incoming.commercialName.trim(),
      logo_path: baseMeta.logoPath,
      series_prefix: incoming.seriesPrefix.trim(),
      footer_notes: typeof incoming.footerNotes === 'string' && incoming.footerNotes.trim()
        ? incoming.footerNotes.trim()
        : (existing?.footer_notes || 'Documento borrador de pruebas (STAGING). Sin validez fiscal.'),
      version: (existing?.version || 1) + 1,
      updated_at: nowIso
    };

    if (existing?.id) {
      const { data: updH, error: updHErr } = await supabase
        .from('invoicing_house_profiles')
        .update(houseFields)
        .eq('id', existing.id)
        .select('*')
        .single();
      if (updHErr) {
        throw new Error(`No se pudo guardar el perfil de ${houseKey}: ${updHErr.message}`);
      }
      updatedHouses.push(updH);
    } else {
      const { data: insH, error: insHErr } = await supabase
        .from('invoicing_house_profiles')
        .insert({ house_id: houseKey, ...houseFields })
        .select('*')
        .single();
      if (insHErr) {
        throw new Error(`No se pudo crear el perfil de ${houseKey}: ${insHErr.message}`);
      }
      updatedHouses.push(insH);
    }
  }

  // Registro append-only de auditoría sin PII (solo metadatos operativos)
  await supabase.from('invoicing_audit_log').insert({
    entity_type: 'fiscal_config',
    target_entity_id: updatedIssuer.id,
    action: currentIssuer?.id ? 'update_fiscal_config' : 'create_fiscal_config',
    actor_user_id: actorUserId || null,
    before_state: currentIssuer
      ? {
          issuer_version: currentIssuer.version ?? null,
          default_tax_treatment: currentIssuer.default_tax_treatment ?? null,
          default_vat_rate_bps: currentIssuer.default_vat_rate_bps,
          default_pricing_mode: currentIssuer.default_pricing_mode ?? null,
          simplified_limit_cents: currentIssuer.simplified_limit_cents ?? null
        }
      : null,
    after_state: {
      issuer_version: updatedIssuer.version ?? null,
      default_tax_treatment: updatedIssuer.default_tax_treatment ?? null,
      default_vat_rate_bps: updatedIssuer.default_vat_rate_bps,
      default_pricing_mode: updatedIssuer.default_pricing_mode ?? pricingMode,
      simplified_limit_cents: updatedIssuer.simplified_limit_cents ?? simplifiedLimitCents,
      billing_start_date: updatedIssuer.billing_start_date ?? billingStartDate,
      series_gredos: updatedHouses.find((h) => h.house_id === 'gredos')?.series_prefix || null,
      series_valles: updatedHouses.find((h) => h.house_id === 'valles')?.series_prefix || null
    }
  });

  return mapDbToFiscalConfig(updatedIssuer, updatedHouses);
}
