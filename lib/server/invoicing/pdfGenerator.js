import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  formatCurrencyES,
  formatDateES,
  INVOICE_KINDS,
  INVOICE_FORMATS,
  TAX_TREATMENTS
} from '../../../src/utils/invoicingCalculator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, '../../..');

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 42;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;

const HOUSE_THEMES = {
  gredos: {
    commercialName: 'La Libélula de Gredos',
    website: 'www.lalibeluladegredos.com',
    primary: rgb(26 / 255, 60 / 255, 40 / 255), // #1a3c28
    primaryBorder: rgb(26 / 255, 60 / 255, 40 / 255),
    softBg: rgb(240 / 255, 253 / 255, 244 / 255), // #f0fdf4
    logoFile: 'Logo-Gredos.png',
    pdfLogoFile: 'Logo-Gredos-pdf.png',
    thankYouText:
      'Gracias por confiar en La Libélula de Gredos. Esperamos volver a recibirles muy pronto.'
  },
  valles: {
    commercialName: 'La Libélula de Valles',
    website: 'www.lalibeluladevalles.com',
    primary: rgb(139 / 255, 90 / 255, 43 / 255), // #8b5a2b
    primaryBorder: rgb(139 / 255, 90 / 255, 43 / 255),
    softBg: rgb(253 / 255, 248 / 255, 243 / 255), // #fdf8f3
    logoFile: 'logo-valles.png',
    pdfLogoFile: 'logo-valles-pdf.png',
    thankYouText:
      'Gracias por confiar en La Libélula de Valles. Esperamos volver a recibirles muy pronto.'
  }
};

const COLOR_TEXT = rgb(24 / 255, 34 / 255, 29 / 255);
const COLOR_MUTED = rgb(95 / 255, 108 / 255, 101 / 255);
const COLOR_WHITE = rgb(1, 1, 1);
const COLOR_CARD_GRAY = rgb(248 / 255, 250 / 255, 252 / 255);
const COLOR_BORDER_GRAY = rgb(219 / 255, 226 / 255, 232 / 255);
const COLOR_AMBER_BG = rgb(255 / 255, 251 / 255, 235 / 255);
const COLOR_AMBER_BORDER = rgb(245 / 255, 158 / 255, 11 / 255);
const COLOR_AMBER_TEXT = rgb(146 / 255, 64 / 255, 14 / 255);
const COLOR_NEGATIVE = rgb(153 / 255, 27 / 255, 27 / 255);
const COLOR_RECT_BG = rgb(254 / 255, 242 / 255, 242 / 255);
const COLOR_RECT_BORDER = rgb(252 / 255, 165 / 255, 165 / 255);

// WinAnsi-safe text sanitizer (preserves Spanish accents, ñ, €, —, etc.)
function safeText(input) {
  return String(input ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u202f/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF\u20AC\u2013\u2014\u2018\u2019\u201C\u201D\u2022]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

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

function wrapText(text, font, fontSize, maxWidth) {
  const cleaned = safeText(text);
  if (!cleaned) return [];
  const words = cleaned.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // If single word exceeds maxWidth, split it safely
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function loadLogoBytes(logoFile, pdfLogoFile = null) {
  const candidates = [
    ...(pdfLogoFile
      ? [
          resolve(__dirname, 'assets', pdfLogoFile),
          resolve(PROJECT_ROOT, 'lib', 'server', 'invoicing', 'assets', pdfLogoFile)
        ]
      : []),
    resolve(PROJECT_ROOT, 'public', 'Logos', logoFile),
    resolve(process.cwd(), 'public', 'Logos', logoFile)
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return readFileSync(p);
    }
  }
  return null;
}

function drawRightText(page, text, rightX, y, font, size, color) {
  const clean = safeText(text);
  const w = font.widthOfTextAtSize(clean, size);
  page.drawText(clean, { x: rightX - w, y, size, font, color });
}

/**
 * Genera el PDF A4 de una factura de prueba (STAGING) reproduciendo el diseño aprobado.
 * Nunca incluye comisiones de plataformas ni ingresos netos.
 */
export async function generateInvoicePdfBuffer(invoice) {
  const houseId = invoice?.houseId === 'valles' ? 'valles' : 'gredos';
  const theme = HOUSE_THEMES[houseId];

  const isFiscalReal =
    invoice?.status === 'issued' && invoice?.environmentMode === 'production_fiscal';

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    safeText(
      isFiscalReal
        ? `Factura ${invoice?.simNumber || ''}`
        : `Factura de prueba ${invoice?.simNumber || ''}`
    )
  );
  pdfDoc.setAuthor(safeText(invoice?.issuer?.name || theme.commercialName));
  pdfDoc.setSubject(
    isFiscalReal ? 'FACTURA' : 'FACTURA DE PRUEBA — SIN VALIDEZ FISCAL'
  );

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let cursorY = A4_HEIGHT - 34;

  // 1. Aviso superior obligatorio en documentos simulados (omitido en facturas fiscales reales)
  const isRectifying = invoice?.invoiceKind === INVOICE_KINDS.RECTIFYING;
  if (!isFiscalReal) {
    const bannerHeight = 26;
    const bannerY = cursorY - bannerHeight;
    page.drawRectangle({
      x: MARGIN_X,
      y: bannerY,
      width: CONTENT_WIDTH,
      height: bannerHeight,
      color: COLOR_AMBER_BG,
      borderColor: COLOR_AMBER_BORDER,
      borderWidth: 1.2
    });
    const bannerText = safeText(
      isRectifying
        ? 'FACTURA RECTIFICATIVA DE PRUEBA — SIN VALIDEZ FISCAL'
        : 'FACTURA DE PRUEBA — SIN VALIDEZ FISCAL'
    );
    const bannerW = fontBold.widthOfTextAtSize(bannerText, 9.5);
    page.drawText(bannerText, {
      x: MARGIN_X + (CONTENT_WIDTH - bannerW) / 2,
      y: bannerY + 9,
      size: 9.5,
      font: fontBold,
      color: COLOR_AMBER_TEXT
    });

    cursorY = bannerY - 18;
  }

  // 2. Cabecera en 2 zonas (Logotipo + Emisor a izquierda | Título + Número + Fechas a derecha)
  const headerTopY = cursorY;
  const logoSize = 66;
  const logoBytes = loadLogoBytes(theme.logoFile, theme.pdfLogoFile);
  if (logoBytes) {
    try {
      const pngImage = await pdfDoc.embedPng(logoBytes);
      page.drawRectangle({
        x: MARGIN_X,
        y: headerTopY - logoSize,
        width: logoSize,
        height: logoSize,
        color: COLOR_WHITE,
        borderColor: COLOR_BORDER_GRAY,
        borderWidth: 0.8
      });
      page.drawImage(pngImage, {
        x: MARGIN_X + 3,
        y: headerTopY - logoSize + 3,
        width: logoSize - 6,
        height: logoSize - 6
      });
    } catch {
      // Si el PNG no pudiera incrustarse, continuar sin romper el PDF
    }
  }

  const issuerX = MARGIN_X + logoSize + 12;
  const issuerMaxW = 240;
  let leftY = headerTopY - 12;

  const commercialName = safeText(invoice?.commercialName || theme.commercialName);
  page.drawText(commercialName, {
    x: issuerX,
    y: leftY,
    size: 13.5,
    font: fontBold,
    color: theme.primary
  });
  leftY -= 15;

  const issuer = invoice?.issuer || {};
  if (issuer.name) {
    for (const line of wrapText(issuer.name, fontBold, 9.2, issuerMaxW)) {
      page.drawText(line, { x: issuerX, y: leftY, size: 9.2, font: fontBold, color: COLOR_TEXT });
      leftY -= 12;
    }
  }
  if (issuer.taxId) {
    page.drawText(safeText(`NIF: ${issuer.taxId}`), {
      x: issuerX,
      y: leftY,
      size: 8.6,
      font: fontBold,
      color: COLOR_TEXT
    });
    leftY -= 11.5;
  }

  const issuerAddressParts = [
    issuer.address,
    [issuer.postalCode, issuer.city].filter(Boolean).join(' '),
    issuer.province ? `(${issuer.province})` : '',
    issuer.country
  ]
    .filter(Boolean)
    .join(', ');

  if (issuerAddressParts) {
    for (const line of wrapText(issuerAddressParts, fontRegular, 8.3, issuerMaxW)) {
      page.drawText(line, { x: issuerX, y: leftY, size: 8.3, font: fontRegular, color: COLOR_MUTED });
      leftY -= 11;
    }
  }
  if (issuer.email) {
    page.drawText(safeText(issuer.email), {
      x: issuerX,
      y: leftY,
      size: 8.3,
      font: fontRegular,
      color: COLOR_MUTED
    });
    leftY -= 11;
  }

  // Zona derecha cabecera
  const rightEdge = MARGIN_X + CONTENT_WIDTH;
  let rightY = headerTopY - 12;
  const heading = getDocumentHeading(invoice?.invoiceKind, invoice?.invoiceFormat);
  drawRightText(page, heading, rightEdge, rightY, fontBold, 14, theme.primary);
  rightY -= 22;

  const simRef = safeText(invoice?.simNumber || 'SIM-BORRADOR');
  const badgeTextW = fontMono.widthOfTextAtSize(simRef, 10.5);
  const badgeW = badgeTextW + 16;
  const badgeH = 20;
  page.drawRectangle({
    x: rightEdge - badgeW,
    y: rightY - 5,
    width: badgeW,
    height: badgeH,
    color: theme.softBg,
    borderColor: theme.primaryBorder,
    borderWidth: 0.8
  });
  page.drawText(simRef, {
    x: rightEdge - badgeW + 8,
    y: rightY + 1.5,
    size: 10.5,
    font: fontMono,
    color: COLOR_TEXT
  });
  rightY -= 19;

  drawRightText(
    page,
    `Fecha de expedición: ${formatDateES(invoice?.issueDate)}`,
    rightEdge,
    rightY,
    fontRegular,
    8.6,
    COLOR_TEXT
  );
  rightY -= 13;
  drawRightText(
    page,
    `Fecha de operación: ${formatDateES(invoice?.operationDate || invoice?.checkIn)}`,
    rightEdge,
    rightY,
    fontRegular,
    8.6,
    COLOR_MUTED
  );
  if (invoice?.accrualDate && invoice.accrualDate !== (invoice?.operationDate || invoice?.checkIn)) {
    rightY -= 13;
    drawRightText(
      page,
      `Fecha de devengo: ${formatDateES(invoice.accrualDate)}`,
      rightEdge,
      rightY,
      fontRegular,
      8.6,
      COLOR_MUTED
    );
  }

  const headerBottomY = Math.min(headerTopY - logoSize, leftY, rightY) - 10;
  page.drawLine({
    start: { x: MARGIN_X, y: headerBottomY },
    end: { x: rightEdge, y: headerBottomY },
    thickness: 2.2,
    color: theme.primary
  });

  cursorY = headerBottomY - 18;

  // 3. Bloques paralelos: Datos del cliente y Detalle de la estancia
  const gap = 14;
  const cardW = (CONTENT_WIDTH - gap) / 2;
  const customer = invoice?.customer || {};

  const customerLines = [];
  if (customer.taxId) customerLines.push({ text: `NIF/NIE/CIF: ${customer.taxId}`, bold: true });
  if (customer.address) {
    for (const l of wrapText(customer.address, fontRegular, 8.6, cardW - 22)) {
      customerLines.push({ text: l, bold: false });
    }
  }
  const custLoc = [
    customer.postalCode,
    customer.city,
    customer.province ? `(${customer.province})` : '',
    customer.country ? `, ${customer.country}` : ''
  ]
    .filter(Boolean)
    .join(' ')
    .replace(' ,', ',');
  if (custLoc) {
    for (const l of wrapText(custLoc, fontRegular, 8.6, cardW - 22)) {
      customerLines.push({ text: l, bold: false });
    }
  }
  if (customer.email) {
    customerLines.push({ text: customer.email, bold: false });
  }

  const DEFAULT_HOUSE_ADDRESSES = {
    gredos: 'Calle Las Eras, 5\n05635 Navarredonda de Gredos (Ávila), España.',
    valles: 'Calle Palomera, 4\n19225 Puebla de Valles (Guadalajara), España.'
  };
  const accommodationAddress = String(
    invoice?.accommodationAddress || DEFAULT_HOUSE_ADDRESSES[houseId] || ''
  ).trim();

  const stayLines = [];
  if (accommodationAddress) {
    for (const rawLine of accommodationAddress.split(/\r?\n/)) {
      const cleanLine = rawLine.trim();
      if (!cleanLine) continue;
      for (const wrapped of wrapText(cleanLine, fontRegular, 8.2, cardW - 22)) {
        stayLines.push({ text: wrapped, bold: false, muted: true });
      }
    }
  }
  stayLines.push({
    text: `Estancia: ${formatDateES(invoice?.checkIn)} a ${formatDateES(invoice?.checkOut)} (${invoice?.nights || 1} ${Number(invoice?.nights) === 1 ? 'noche' : 'noches'})`,
    bold: false
  });

  const leftCardH = 44 + Math.max(customerLines.length, 2) * 13;
  const rightCardH = 44 + Math.max(stayLines.length, 2) * 13;
  const cardH = Math.max(leftCardH, rightCardH, 86);
  const cardY = cursorY - cardH;

  // Tarjeta izquierda: Cliente
  page.drawRectangle({
    x: MARGIN_X,
    y: cardY,
    width: cardW,
    height: cardH,
    color: theme.softBg,
    borderColor: COLOR_BORDER_GRAY,
    borderWidth: 0.8
  });
  let cy = cursorY - 16;
  page.drawText('DATOS DEL CLIENTE', {
    x: MARGIN_X + 11,
    y: cy,
    size: 7.5,
    font: fontBold,
    color: theme.primary
  });
  cy -= 15;
  page.drawText(safeText(customer.name || 'Sin especificar'), {
    x: MARGIN_X + 11,
    y: cy,
    size: 9.8,
    font: fontBold,
    color: COLOR_TEXT
  });
  cy -= 13;
  for (const item of customerLines) {
    page.drawText(safeText(item.text), {
      x: MARGIN_X + 11,
      y: cy,
      size: 8.5,
      font: item.bold ? fontBold : fontRegular,
      color: item.bold ? COLOR_TEXT : COLOR_MUTED
    });
    cy -= 12.5;
  }

  // Tarjeta derecha: Estancia
  const rightCardX = MARGIN_X + cardW + gap;
  page.drawRectangle({
    x: rightCardX,
    y: cardY,
    width: cardW,
    height: cardH,
    color: COLOR_CARD_GRAY,
    borderColor: COLOR_BORDER_GRAY,
    borderWidth: 0.8
  });
  let sy = cursorY - 16;
  page.drawText('DETALLE DE LA ESTANCIA', {
    x: rightCardX + 11,
    y: sy,
    size: 7.5,
    font: fontBold,
    color: theme.primary
  });
  sy -= 15;
  page.drawText(commercialName, {
    x: rightCardX + 11,
    y: sy,
    size: 9.8,
    font: fontBold,
    color: COLOR_TEXT
  });
  sy -= 13;
  for (const item of stayLines) {
    for (const l of wrapText(item.text, fontRegular, 8.5, cardW - 22)) {
      page.drawText(l, {
        x: rightCardX + 11,
        y: sy,
        size: 8.5,
        font: fontRegular,
        color: COLOR_TEXT
      });
      sy -= 12.5;
    }
  }

  cursorY = cardY - 18;

  // 3b. Bloque específico de rectificación (solo cuando document_kind === 'rectifying')
  if (isRectifying) {
    const modeLabel =
      invoice?.rectificationMode === 'substitution' ? 'Por sustitución' : 'Por diferencias';
    const refLine = `Factura original rectificada: ${invoice?.rectifiedDocumentNumber || '—'} (fecha ${formatDateES(invoice?.rectifiedDocumentDate)}) · Modalidad: ${modeLabel}`;
    const reasonLines = wrapText(
      `Motivo de rectificación: ${invoice?.rectificationReason || 'No especificado'}`,
      fontRegular,
      8.3,
      CONTENT_WIDTH - 22
    );
    const subLines =
      invoice?.rectificationMode === 'substitution' && invoice?.substitutionTarget
        ? [
            `Nuevo importe sustituido: ${formatCurrencyES(invoice.substitutionTarget.totalAmount)} (base ${formatCurrencyES(invoice.substitutionTarget.taxBase)} + IVA ${formatCurrencyES(invoice.substitutionTarget.vatAmount)}) · Diferencia neta aplicada: ${formatCurrencyES(invoice?.totalAmount)}`
          ]
        : [];
    const rectBoxH = 26 + reasonLines.length * 11.5 + subLines.length * 11.5;
    const rectBoxY = cursorY - rectBoxH;

    page.drawRectangle({
      x: MARGIN_X,
      y: rectBoxY,
      width: CONTENT_WIDTH,
      height: rectBoxH,
      color: COLOR_RECT_BG,
      borderColor: COLOR_RECT_BORDER,
      borderWidth: 0.9
    });

    let rby = cursorY - 14;
    page.drawText(safeText(refLine), {
      x: MARGIN_X + 11,
      y: rby,
      size: 8.4,
      font: fontBold,
      color: COLOR_NEGATIVE
    });
    rby -= 12.5;
    for (const rl of reasonLines) {
      page.drawText(rl, {
        x: MARGIN_X + 11,
        y: rby,
        size: 8.3,
        font: fontRegular,
        color: COLOR_TEXT
      });
      rby -= 11.5;
    }
    for (const sl of subLines) {
      page.drawText(safeText(sl), {
        x: MARGIN_X + 11,
        y: rby,
        size: 8.1,
        font: fontBold,
        color: COLOR_TEXT
      });
      rby -= 11.5;
    }
    cursorY = rectBoxY - 14;
  } else {
    cursorY = cardY - 22;
  }

  // 4. Tabla de conceptos con Cantidad y Precio unitario sin IVA (art. 6.1.f RD 1619/2012)
  const tableHeaderH = 25;
  const colConceptW = 200;
  const colQtyRight = MARGIN_X + colConceptW + 32;
  const colUnitRight = colQtyRight + 74;
  const colBaseRight = colUnitRight + 68;
  const colVatRight = colBaseRight + 68;
  const colTotalRight = rightEdge - 8;

  page.drawRectangle({
    x: MARGIN_X,
    y: cursorY - tableHeaderH,
    width: CONTENT_WIDTH,
    height: tableHeaderH,
    color: theme.primary
  });
  const thY = cursorY - 16;
  page.drawText('CONCEPTO', { x: MARGIN_X + 8, y: thY, size: 7.5, font: fontBold, color: COLOR_WHITE });
  drawRightText(page, 'CANT.', colQtyRight, thY, fontBold, 7.5, COLOR_WHITE);
  drawRightText(page, 'P. UNIT.', colUnitRight, thY, fontBold, 7.5, COLOR_WHITE);
  drawRightText(page, 'BASE IMP.', colBaseRight, thY, fontBold, 7.5, COLOR_WHITE);
  drawRightText(page, 'IVA', colVatRight, thY, fontBold, 7.5, COLOR_WHITE);
  drawRightText(page, 'TOTAL', colTotalRight, thY, fontBold, 7.5, COLOR_WHITE);

  const multiLines =
    Array.isArray(invoice?.mixedLines) && invoice.mixedLines.length > 1
      ? invoice.mixedLines
      : Array.isArray(invoice?.lines) && invoice.lines.length > 1
        ? invoice.lines
        : null;

  const isExempt = invoice?.taxTreatment === TAX_TREATMENTS.EXEMPT;
  const isNotSubject = invoice?.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;

  if (multiLines) {
    let tableY = cursorY - tableHeaderH;
    for (let idx = 0; idx < multiLines.length; idx++) {
      const ln = multiLines[idx];
      const lnExempt = ln.taxTreatment === TAX_TREATMENTS.EXEMPT;
      const lnNotSubj = ln.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT;
      const lnConceptLines = wrapText(safeText(ln.concept || `Concepto ${idx + 1}`), fontBold, 8.4, colConceptW - 10);
      const lnExtraNotes = [];
      if ((lnExempt || lnNotSubj) && ln.exemptionReason) {
        for (const l of wrapText(ln.exemptionReason, fontRegular, 7.6, colConceptW - 10)) {
          lnExtraNotes.push(l);
        }
      }
      const lnRowH = Math.max(36, 18 + lnConceptLines.length * 12 + lnExtraNotes.length * 10.5);
      const lnRowY = tableY - lnRowH;
      page.drawRectangle({
        x: MARGIN_X,
        y: lnRowY,
        width: CONTENT_WIDTH,
        height: lnRowH,
        color: idx % 2 === 1 ? COLOR_CARD_GRAY : COLOR_WHITE,
        borderColor: COLOR_BORDER_GRAY,
        borderWidth: 0.8
      });

      let lry = tableY - 14;
      for (const cl of lnConceptLines) {
        page.drawText(cl, { x: MARGIN_X + 8, y: lry, size: 8.4, font: fontBold, color: COLOR_TEXT });
        lry -= 12;
      }
      for (const note of lnExtraNotes) {
        page.drawText(safeText(note), {
          x: MARGIN_X + 8,
          y: lry,
          size: 7.5,
          font: fontRegular,
          color: COLOR_AMBER_TEXT
        });
        lry -= 10.5;
      }

      const lnNumY = tableY - 14;
      drawRightText(page, String(ln.quantity || 1), colQtyRight, lnNumY, fontRegular, 8.4, COLOR_TEXT);
      drawRightText(page, formatCurrencyES(ln.taxBase), colUnitRight, lnNumY, fontRegular, 8.4, COLOR_TEXT);
      drawRightText(page, formatCurrencyES(ln.taxBase), colBaseRight, lnNumY, fontBold, 8.5, COLOR_TEXT);
      const lnVatLabel = lnExempt
        ? 'Exenta'
        : lnNotSubj
          ? 'No sujeta'
          : `${ln.vatRate ?? 0}% (${formatCurrencyES(ln.vatAmount)})`;
      drawRightText(page, lnVatLabel, colVatRight, lnNumY, fontRegular, 8, COLOR_TEXT);
      drawRightText(page, formatCurrencyES(ln.totalAmount), colTotalRight, lnNumY, fontBold, 8.8, theme.primary);
      tableY = lnRowY;
    }
    cursorY = tableY - 18;
  } else {
    const conceptText = safeText(invoice?.concept || 'Estancia en alojamiento rural');
    const conceptLines = wrapText(conceptText, fontBold, 8.6, colConceptW - 10);
    const extraNotes = [];
    if (invoice?.invoiceKind === INVOICE_KINDS.FINAL && Number(invoice?.previouslyInvoicedAdvance) > 0) {
      if (invoice?.fullStayTotal) {
        extraNotes.push(`Importe total de la estancia: ${formatCurrencyES(invoice.fullStayTotal)}`);
      }
      const priors = Array.isArray(invoice?.priorAdvances) ? invoice.priorAdvances : [];
      if (priors.length > 0) {
        for (const adv of priors) {
          extraNotes.push(
            `Anticipo facturado ${adv.simNumber} (${formatDateES(adv.issueDate)}): -${formatCurrencyES(adv.netTotal)}${adv.hasRectifications ? ' (neto tras rectificación)' : ''}`
          );
        }
      } else {
        extraNotes.push(
          `Descontado anticipo facturado anteriormente: ${formatCurrencyES(invoice.previouslyInvoicedAdvance)}`
        );
      }
    }
    if ((isExempt || isNotSubject) && invoice?.exemptionReason) {
      for (const l of wrapText(invoice.exemptionReason, fontRegular, 7.8, colConceptW - 10)) {
        extraNotes.push(l);
      }
    }

    const rowH = Math.max(46, 22 + conceptLines.length * 12.5 + extraNotes.length * 11.5);
    const rowY = cursorY - tableHeaderH - rowH;

    page.drawRectangle({
      x: MARGIN_X,
      y: rowY,
      width: CONTENT_WIDTH,
      height: rowH,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER_GRAY,
      borderWidth: 0.8
    });

    let ry = cursorY - tableHeaderH - 16;
    for (const line of conceptLines) {
      page.drawText(line, { x: MARGIN_X + 8, y: ry, size: 8.6, font: fontBold, color: COLOR_TEXT });
      ry -= 12.5;
    }
    for (const note of extraNotes) {
      page.drawText(safeText(note), {
        x: MARGIN_X + 8,
        y: ry,
        size: 7.7,
        font: fontRegular,
        color: isExempt || isNotSubject ? COLOR_AMBER_TEXT : COLOR_MUTED
      });
      ry -= 11.2;
    }

    const numRowY = cursorY - tableHeaderH - 16;
    const isNegBase = Number(invoice?.taxBase || 0) < 0;
    const isNegTotal = Number(invoice?.totalAmount || 0) < 0;
    drawRightText(page, '1', colQtyRight, numRowY, fontRegular, 8.5, COLOR_TEXT);
    drawRightText(
      page,
      formatCurrencyES(invoice?.taxBase),
      colUnitRight,
      numRowY,
      fontRegular,
      8.5,
      isNegBase ? COLOR_NEGATIVE : COLOR_TEXT
    );
    drawRightText(
      page,
      formatCurrencyES(invoice?.taxBase),
      colBaseRight,
      numRowY,
      fontBold,
      8.6,
      isNegBase ? COLOR_NEGATIVE : COLOR_TEXT
    );
    const vatCellLabel = isExempt
      ? 'Exenta'
      : isNotSubject
        ? 'No sujeta'
        : `${invoice?.vatRate ?? 0}% (${formatCurrencyES(invoice?.vatAmount)})`;
    drawRightText(
      page,
      vatCellLabel,
      colVatRight,
      numRowY,
      fontRegular,
      8.1,
      Number(invoice?.vatAmount || 0) < 0 ? COLOR_NEGATIVE : COLOR_TEXT
    );
    drawRightText(
      page,
      formatCurrencyES(invoice?.totalAmount),
      colTotalRight,
      numRowY,
      fontBold,
      9,
      isNegTotal ? COLOR_NEGATIVE : theme.primary
    );

    cursorY = rowY - 22;
  }

  // 5. Resumen económico con Total destacado (soporta desglose mixto por régimen de IVA)
  const summaryW = 240;
  const summaryX = rightEdge - summaryW;
  const breakdownRows = [];
  if (Array.isArray(invoice?.taxBreakdown) && invoice.taxBreakdown.length > 1) {
    for (const tb of invoice.taxBreakdown) {
      const lbl =
        tb.taxTreatment === TAX_TREATMENTS.EXEMPT
          ? 'Base (Exenta)'
          : tb.taxTreatment === TAX_TREATMENTS.NOT_SUBJECT
            ? 'Base (No sujeta)'
            : `Base (IVA ${tb.vatRate} %)`;
      breakdownRows.push({ label: lbl, value: formatCurrencyES(tb.taxBase) });
      if (tb.taxTreatment === TAX_TREATMENTS.TAXABLE) {
        breakdownRows.push({ label: `IVA (${tb.vatRate} %)`, value: formatCurrencyES(tb.vatAmount) });
      }
    }
  } else {
    breakdownRows.push({ label: 'Base imponible', value: formatCurrencyES(invoice?.taxBase) });
    breakdownRows.push({
      label: isExempt
        ? 'IVA (Exenta)'
        : isNotSubject
          ? 'IVA (No sujeta)'
          : `IVA (${invoice?.vatRate ?? 0} %)`,
      value: isExempt ? 'Exenta' : isNotSubject ? 'No sujeta' : formatCurrencyES(invoice?.vatAmount)
    });
  }
  const summaryTopH = 14 + breakdownRows.length * 17;
  const summaryBotH = 30;
  const summaryTopY = cursorY - summaryTopH;
  const summaryBotY = summaryTopY - summaryBotH;

  page.drawRectangle({
    x: summaryX,
    y: summaryTopY,
    width: summaryW,
    height: summaryTopH,
    color: theme.softBg,
    borderColor: COLOR_BORDER_GRAY,
    borderWidth: 0.8
  });

  let sumRowY = summaryTopY + summaryTopH - 18;
  for (const sRow of breakdownRows) {
    page.drawText(safeText(sRow.label), {
      x: summaryX + 12,
      y: sumRowY,
      size: 8.8,
      font: fontRegular,
      color: COLOR_MUTED
    });
    drawRightText(page, sRow.value, rightEdge - 12, sumRowY, fontBold, 9, COLOR_TEXT);
    sumRowY -= 17;
  }

  page.drawRectangle({
    x: summaryX,
    y: summaryBotY,
    width: summaryW,
    height: summaryBotH,
    color: theme.primary
  });
  page.drawText('TOTAL FACTURA', {
    x: summaryX + 12,
    y: summaryBotY + 10.5,
    size: 10.5,
    font: fontBold,
    color: COLOR_WHITE
  });
  drawRightText(
    page,
    formatCurrencyES(invoice?.totalAmount),
    rightEdge - 12,
    summaryBotY + 10.5,
    fontBold,
    11,
    COLOR_WHITE
  );

  // 6. Pie de página corporativo fijado en zona inferior (evita cortes y páginas duplicadas)
  const footerLineY = 72;
  page.drawLine({
    start: { x: MARGIN_X, y: footerLineY },
    end: { x: rightEdge, y: footerLineY },
    thickness: 1.2,
    color: COLOR_BORDER_GRAY
  });

  const thankLines = wrapText(theme.thankYouText, fontRegular, 8.2, CONTENT_WIDTH - 165);
  let fy = footerLineY - 14;
  for (const l of thankLines) {
    page.drawText(l, { x: MARGIN_X, y: fy, size: 8.2, font: fontRegular, color: COLOR_MUTED });
    fy -= 11;
  }

  drawRightText(page, theme.website, rightEdge, footerLineY - 14, fontBold, 8.6, theme.primary);
  if (!isFiscalReal) {
    page.drawText(
      safeText('FACTURA DE PRUEBA — SIN VALIDEZ FISCAL · Entorno STAGING'),
      {
        x: MARGIN_X,
        y: 32,
        size: 7.5,
        font: fontBold,
        color: COLOR_AMBER_TEXT
      }
    );
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
