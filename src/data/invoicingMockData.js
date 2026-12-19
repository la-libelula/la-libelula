/**
 * Datos 100 % FICTICIOS para la Fase F1 (Simulación visual del módulo de Facturación).
 * No contiene datos personales reales ni accede a Supabase.
 */

export const MOCK_FISCAL_CONFIG_DEFAULT = {
  issuer: {
    name: 'Alojamientos Rurales La Libélula (EJEMPLO FICTICIO)',
    taxId: '00000000T',
    address: 'Calle Ejemplo 10',
    postalCode: '05635',
    city: 'Hoyos del Espino',
    province: 'Ávila',
    country: 'España',
    email: 'facturacion.ejemplo@lalibelula.local'
  },
  accommodations: {
    gredos: {
      id: 'gredos',
      commercialName: 'La Libélula de Gredos',
      website: 'https://www.lalibeluladegredos.com',
      primaryColor: '#1a3c28',
      accentColor: '#2f6845',
      softBg: '#f0fdf4',
      logoPath: '/Logos/Logo-Gredos.png',
      logoNote: 'Logotipo original de La Libélula de Gredos (/Logos/Logo-Gredos.png).',
      seriesPrefix: 'SIM-G2026',
      thankYouText: 'Gracias por confiar en La Libélula de Gredos. Esperamos volver a recibirles muy pronto.'
    },
    valles: {
      id: 'valles',
      commercialName: 'La Libélula de Valles',
      website: 'https://www.lalibeluladevalles.com',
      primaryColor: '#8b5a2b',
      accentColor: '#6b4423',
      softBg: '#fdf8f3',
      logoPath: '/Logos/logo-valles.png',
      logoNote: 'Logotipo original de La Libélula de Valles (/Logos/logo-valles.png).',
      seriesPrefix: 'SIM-V2026',
      thankYouText: 'Gracias por confiar en La Libélula de Valles. Esperamos volver a recibirles muy pronto.'
    }
  },
  defaults: {
    seriesMode: 'separate', // 'separate' | 'shared'
    seriesShared: 'SIM-2026',
    invoiceFormat: 'simplified',
    simplifiedLimitEur: 3000,
    pricingMode: 'vat_included',
    taxOption: '10',
    billingStartDate: '2026-12-01'
  }
};

// Alias de compatibilidad
export const MOCK_ISSUER_DEFAULT = {
  ...MOCK_FISCAL_CONFIG_DEFAULT.issuer,
  seriesMode: MOCK_FISCAL_CONFIG_DEFAULT.defaults.seriesMode,
  seriesGredos: MOCK_FISCAL_CONFIG_DEFAULT.accommodations.gredos.seriesPrefix,
  seriesValles: MOCK_FISCAL_CONFIG_DEFAULT.accommodations.valles.seriesPrefix,
  seriesShared: MOCK_FISCAL_CONFIG_DEFAULT.defaults.seriesShared
};

export const MOCK_PENDING_BOOKINGS = [
  {
    id: 'mock-res-001',
    reference: 'RES-2026-041',
    houseId: 'gredos',
    guestName: 'Laura Fernández DEMO',
    createdAt: '2026-02-18',
    checkIn: '2026-04-10',
    checkOut: '2026-04-12',
    nights: 2,
    channelId: 'web',
    totalAmount: 550.0,
    netIncome: 550.0,
    deposit: 150.0,
    previouslyInvoicedAdvance: 0,
    customerDefaults: {
      name: 'Laura Fernández DEMO',
      taxId: '12345678Z',
      address: 'Calle Ficticia 24, 2ºB',
      postalCode: '28001',
      city: 'Madrid',
      province: 'Madrid',
      country: 'España',
      email: 'laura.demo@example.com'
    }
  },
  {
    id: 'mock-res-002',
    reference: 'RES-2026-048',
    houseId: 'valles',
    guestName: 'Carlos Navarro DEMO',
    createdAt: '2026-03-04',
    checkIn: '2026-05-01',
    checkOut: '2026-05-03',
    nights: 2,
    channelId: 'booking',
    totalAmount: 510.0,
    netIncome: 433.5,
    deposit: 0,
    previouslyInvoicedAdvance: 0,
    customerDefaults: {
      name: 'Carlos Navarro DEMO',
      taxId: '',
      address: '',
      postalCode: '',
      city: '',
      province: '',
      country: 'España',
      email: 'carlos.demo@example.com'
    }
  },
  {
    id: 'mock-res-003',
    reference: 'RES-2026-052',
    houseId: 'gredos',
    guestName: 'Elena Morales DEMO',
    createdAt: '2026-03-10',
    checkIn: '2026-05-15',
    checkOut: '2026-05-18',
    nights: 3,
    channelId: 'direct',
    totalAmount: 780.0,
    netIncome: 780.0,
    deposit: 200.0,
    previouslyInvoicedAdvance: 200.0, // Ya tiene una factura de anticipo simulada (SIM-G2026-0001)
    customerDefaults: {
      name: 'Elena Morales DEMO',
      taxId: '22222222J',
      address: 'Avda. de la Sierra 8',
      postalCode: '45001',
      city: 'Toledo',
      province: 'Toledo',
      country: 'España',
      email: 'elena.demo@example.com'
    }
  },
  {
    id: 'mock-res-004',
    reference: 'RES-2026-063',
    houseId: 'valles',
    guestName: 'Consultora Norte S.L. DEMO',
    createdAt: '2026-03-22',
    checkIn: '2026-06-19',
    checkOut: '2026-06-21',
    nights: 2,
    channelId: 'airbnb',
    totalAmount: 620.0,
    netIncome: 527.0,
    deposit: 0,
    previouslyInvoicedAdvance: 0,
    customerDefaults: {
      name: 'Consultora Norte S.L. DEMO',
      taxId: 'B00000001',
      address: 'Paseo Empresarial 100',
      postalCode: '48001',
      city: 'Bilbao',
      province: 'Vizcaya',
      country: 'España',
      email: 'admin.demo@consultoranorte.local'
    }
  }
];

export const MOCK_INITIAL_DRAFTS = [
  {
    id: 'draft-sim-01',
    bookingId: 'mock-res-002',
    bookingReference: 'RES-2026-048',
    houseId: 'valles',
    channelId: 'booking',
    checkIn: '2026-05-01',
    checkOut: '2026-05-03',
    nights: 2,
    invoiceKind: 'full',
    invoiceFormat: 'complete',
    pricingMode: 'vat_included',
    taxTreatment: 'taxable',
    vatRate: 10,
    exemptionReason: '',
    concept: 'Alojamiento rural de alquiler íntegro en La Libélula de Valles, del 01/05/2026 al 03/05/2026 (2 noches).',
    amountInput: 510.0,
    previouslyInvoicedAdvance: 0,
    taxBase: 463.64,
    vatAmount: 46.36,
    totalAmount: 510.0,
    issueDate: '2026-05-03',
    operationDate: '2026-05-01',
    paymentDate: '2026-05-01',
    createdAt: '2026-05-01T10:15:00.000Z',
    updatedAt: '2026-05-01T10:15:00.000Z',
    status: 'draft',
    customer: {
      name: 'Carlos Navarro DEMO',
      taxId: '',
      address: '',
      postalCode: '',
      city: '',
      province: '',
      country: 'España',
      email: 'carlos.demo@example.com'
    },
    issuer: { ...MOCK_ISSUER_DEFAULT }
  }
];

export const MOCK_INITIAL_ISSUED = [
  {
    id: 'issued-sim-03',
    simNumber: 'SIM-G2026-0002',
    bookingId: 'mock-res-009',
    bookingReference: 'RES-2026-030',
    houseId: 'gredos',
    channelId: 'direct',
    checkIn: '2026-03-20',
    checkOut: '2026-03-22',
    nights: 2,
    invoiceKind: 'full',
    invoiceFormat: 'complete',
    pricingMode: 'vat_excluded',
    taxTreatment: 'exempt',
    vatRate: 0,
    exemptionReason: 'Operación exenta de IVA (ejemplo de simulación sujeto a criterio de gestoría).',
    concept: 'Alojamiento rural de alquiler íntegro en La Libélula de Gredos, del 20/03/2026 al 22/03/2026 (2 noches).',
    taxBase: 500.0,
    vatAmount: 0.0,
    totalAmount: 500.0,
    previouslyInvoicedAdvance: 0,
    issueDate: '2026-03-22',
    operationDate: '2026-03-20',
    paymentDate: '2026-03-20',
    status: 'simulated_issued',
    customer: {
      name: 'Asociación Cultural Ejemplo DEMO',
      taxId: 'G00000002',
      address: 'Plaza Mayor 1',
      postalCode: '05001',
      city: 'Ávila',
      province: 'Ávila',
      country: 'España',
      email: 'contacto.demo@asociacion.local'
    },
    issuer: { ...MOCK_ISSUER_DEFAULT }
  },
  {
    id: 'issued-sim-01',
    simNumber: 'SIM-G2026-0001',
    bookingId: 'mock-res-003',
    bookingReference: 'RES-2026-052',
    houseId: 'gredos',
    channelId: 'direct',
    checkIn: '2026-05-15',
    checkOut: '2026-05-18',
    nights: 3,
    invoiceKind: 'advance',
    invoiceFormat: 'complete',
    pricingMode: 'vat_included',
    taxTreatment: 'taxable',
    vatRate: 10,
    exemptionReason: '',
    concept: 'Anticipo de alojamiento rural de alquiler íntegro en La Libélula de Gredos, del 15/05/2026 al 18/05/2026 (3 noches).',
    taxBase: 181.82,
    vatAmount: 18.18,
    totalAmount: 200.0,
    previouslyInvoicedAdvance: 0,
    issueDate: '2026-03-12',
    operationDate: '2026-05-15',
    paymentDate: '2026-03-12',
    status: 'simulated_issued',
    customer: {
      name: 'Elena Morales DEMO',
      taxId: '22222222J',
      address: 'Avda. de la Sierra 8',
      postalCode: '45001',
      city: 'Toledo',
      province: 'Toledo',
      country: 'España',
      email: 'elena.demo@example.com'
    },
    issuer: { ...MOCK_ISSUER_DEFAULT }
  },
  {
    id: 'issued-sim-02',
    simNumber: 'SIM-V2026-0001',
    bookingId: 'mock-res-000',
    bookingReference: 'RES-2026-019',
    houseId: 'valles',
    channelId: 'web',
    checkIn: '2026-02-14',
    checkOut: '2026-02-16',
    nights: 2,
    invoiceKind: 'full',
    invoiceFormat: 'simplified',
    pricingMode: 'vat_included',
    taxTreatment: 'taxable',
    vatRate: 10,
    exemptionReason: '',
    concept: 'Alojamiento rural de alquiler íntegro en La Libélula de Valles, del 14/02/2026 al 16/02/2026 (2 noches).',
    taxBase: 500.0,
    vatAmount: 50.0,
    totalAmount: 550.0,
    previouslyInvoicedAdvance: 0,
    issueDate: '2026-02-16',
    operationDate: '2026-02-14',
    paymentDate: '2026-02-14',
    status: 'simulated_issued',
    customer: {
      name: 'Miguel Santos DEMO',
      taxId: '33333333P',
      address: 'Calle Roble 4',
      postalCode: '19001',
      city: 'Guadalajara',
      province: 'Guadalajara',
      country: 'España',
      email: 'miguel.demo@example.com'
    },
    issuer: { ...MOCK_ISSUER_DEFAULT }
  }
];
