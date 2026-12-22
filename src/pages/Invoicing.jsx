import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  FileText,
  AlertTriangle,
  Search,
  Eye,
  Edit3,
  Trash2,
  PlusCircle,
  BarChart3,
  Clock,
  CheckCircle2,
  Receipt,
  Settings,
  SlidersHorizontal,
  ArrowUpDown,
  RefreshCw,
  Download,
  FileArchive,
  FileSpreadsheet,
  RotateCcw,
  Wallet,
  MoreVertical,
  Ban
} from 'lucide-react';
import { HOUSES, CHANNELS } from '../utils/constants';
import { MOCK_FISCAL_CONFIG_DEFAULT } from '../data/invoicingMockData';
import {
  formatCurrencyES,
  formatDateES,
  formatDateTimeES,
  computeFiscalSummary,
  getBookingInvoicingState,
  getBookingEconomicSummary,
  resolveDefaultInvoiceFormat,
  evaluateDraftCompleteness,
  eurosToCents,
  centsToEuros,
  DEFAULT_SIMPLIFIED_LIMIT_EUR,
  TAX_TREATMENTS,
  INVOICE_KINDS,
  INVOICE_FORMATS
} from '../utils/invoicingCalculator';
import InvoicePrepModal from '../components/invoicing/InvoicePrepModal';
import FiscalConfigModal from '../components/invoicing/FiscalConfigModal';
import PaymentRecordModal from '../components/invoicing/PaymentRecordModal';
import BookingClassificationModal from '../components/invoicing/BookingClassificationModal';
import {
  fetchFiscalConfig,
  saveFiscalConfig,
  fetchInvoicingBookings,
  fetchDrafts,
  saveDraftApi,
  deleteDraftApi,
  fetchIssuedInvoices,
  issueTestInvoiceApi,
  getInvoicePdfUrlApi,
  retryInvoicePdfApi,
  downloadInvoicesZipApi,
  setBookingClassificationApi,
  saveBookingCustomerApi
} from '../services/invoicingApi';
import { buildIssuedInvoicesCsv, buildFiscalSummaryCsv, buildVatRegisterCsv } from '../utils/invoicingCsvExport';
import { useAuth } from '../context/AuthContext';
import './Invoicing.css';

const KIND_BADGE = {
  [INVOICE_KINDS.ADVANCE]: 'Anticipo',
  [INVOICE_KINDS.FINAL]: 'Final',
  [INVOICE_KINDS.FULL]: 'Íntegra',
  [INVOICE_KINDS.RECTIFYING]: 'Rectificativa'
};

const HOUSE_COLORS = {
  gredos: { primary: '#1a3c28', soft: '#f0fdf4', label: 'Verde Gredos' },
  valles: { primary: '#8b5a2b', soft: '#fdf8f3', label: 'Marrón Valles' }
};

const Invoicing = () => {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('pending'); // pending | drafts | issued | summary

  // Filtros globales
  const [houseFilter, setHouseFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Ordenación de reservas pendientes (F1-MEJ-001)
  const [pendingSort, setPendingSort] = useState('checkIn_asc');

  // Filtros y ordenación del historial de Emitidas (F4.1)
  const [issuedYear, setIssuedYear] = useState('all');
  const [issuedQuarter, setIssuedQuarter] = useState('all');
  const [issuedKind, setIssuedKind] = useState('all');
  const [issuedSort, setIssuedSort] = useState('issueDate_desc');
  const [selectedIssuedIds, setSelectedIssuedIds] = useState([]);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);

  // Filtros específicos de Resumen Fiscal (F4.4)
  const [summaryYear, setSummaryYear] = useState('2026');
  const [summaryQuarter, setSummaryQuarter] = useState('all');
  const [summaryHouse, setSummaryHouse] = useState('all');
  const [summaryChannel, setSummaryChannel] = useState('all');
  const [summaryDateBasis, setSummaryDateBasis] = useState('issueDate');
  const [isDownloadingSummaryZip, setIsDownloadingSummaryZip] = useState(false);

  // Configuración fiscal persistente (STAGING o Producción según runtime del servidor)
  const [fiscalConfig, setFiscalConfig] = useState(MOCK_FISCAL_CONFIG_DEFAULT);
  const [fiscalRuntime, setFiscalRuntime] = useState({
    environmentMode: 'staging_sim',
    isProductionFiscal: false,
    fiscalEmissionEnabled: true,
    pdfBucket: 'invoicing-pdfs-staging'
  });
  const [configError, setConfigError] = useState('');

  // Reservas reales desde public.bookings de STAGING (sin fallback a mocks)
  const [allBookings, setAllBookings] = useState([]);
  const [bookingsLoading, setBookingsLoading] = useState(true);
  const [bookingsError, setBookingsError] = useState('');

  // Borradores y facturas de prueba persistentes en STAGING (sin datos mock precargados)
  const [drafts, setDrafts] = useState([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [draftsError, setDraftsError] = useState('');
  const [deletingDraftId, setDeletingDraftId] = useState(null);
  const [issuedInvoices, setIssuedInvoices] = useState([]);
  const [issuedLoading, setIssuedLoading] = useState(true);
  const [issuedError, setIssuedError] = useState('');
  const [pdfActionDocId, setPdfActionDocId] = useState(null);
  const [pendingDeleteDraftId, setPendingDeleteDraftId] = useState(null);
  const confirmLockRef = useRef(false);
  const feedbackTimerRef = useRef(null);

  // Modales
  const [modalState, setModalState] = useState({
    isOpen: false,
    booking: null,
    draft: null,
    rectifyingInvoice: null,
    rectifiableSummary: null,
    readOnlyPreview: false
  });
  const [isConfigOpen, setIsConfigOpen] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('config') === '1';
    } catch {
      return false;
    }
  });
  const [paymentModalBookingId, setPaymentModalBookingId] = useState(null);
  const [pendingViewFilter, setPendingViewFilter] = useState('pending');
  const [openMenuBookingId, setOpenMenuBookingId] = useState(null);
  const [classificationModal, setClassificationModal] = useState({
    isOpen: false,
    mode: 'deferred',
    booking: null
  });
  const [recoveringBookingId, setRecoveringBookingId] = useState(null);
  const [simFeedback, setSimFeedback] = useState('');

  const loadBookings = useCallback(async () => {
    setBookingsLoading(true);
    setBookingsError('');
    try {
      const data = await fetchInvoicingBookings();
      setAllBookings(Array.isArray(data?.bookings) ? data.bookings : []);
    } catch (err) {
      setAllBookings([]);
      setBookingsError(err?.message || 'No se pudieron cargar las reservas.');
    } finally {
      setBookingsLoading(false);
    }
  }, []);

  const loadDrafts = useCallback(async () => {
    setDraftsLoading(true);
    setDraftsError('');
    try {
      const list = await fetchDrafts();
      setDrafts(Array.isArray(list) ? list : []);
    } catch (err) {
      setDrafts([]);
      setDraftsError(err?.message || 'No se pudieron cargar los borradores.');
    } finally {
      setDraftsLoading(false);
    }
  }, []);

  const loadIssuedInvoices = useCallback(async () => {
    setIssuedLoading(true);
    setIssuedError('');
    try {
      const list = await fetchIssuedInvoices();
      setIssuedInvoices(Array.isArray(list) ? list : []);
    } catch (err) {
      setIssuedInvoices([]);
      setIssuedError(err?.message || 'No se pudieron cargar las facturas emitidas.');
    } finally {
      setIssuedLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const persisted = await fetchFiscalConfig();
        if (!cancelled && persisted) {
          if (persisted._runtime) {
            setFiscalRuntime(persisted._runtime);
          }
          setFiscalConfig((prev) => ({
            ...prev,
            ...persisted,
            defaults: {
              ...prev.defaults,
              ...(persisted.defaults || {})
            }
          }));
          setConfigError('');
        }
      } catch (err) {
        if (!cancelled) {
          setConfigError(err?.message || 'No se pudo cargar la configuración fiscal.');
        }
      }
    })();
    loadBookings();
    loadDrafts();
    loadIssuedInvoices();
    return () => {
      cancelled = true;
    };
  }, [loadBookings, loadDrafts, loadIssuedInvoices]);

  const getHouseName = (id) =>
    fiscalConfig?.accommodations?.[id]?.commercialName ||
    HOUSES.find((h) => h.id === id)?.name ||
    id;
  const getChannelName = (id) => CHANNELS.find((c) => c.id === id)?.name || id;
  const getHouseColor = (id) => HOUSE_COLORS[id]?.primary || 'var(--color-primary)';

  const billingStartDate = fiscalConfig?.defaults?.billingStartDate || '2026-12-01';

  // Estado de facturación por reserva derivado exclusivamente de facturas confirmadas (nunca borradores)
  const bookingsWithState = useMemo(() => {
    return allBookings.map((b) => {
      const invoicingState = getBookingInvoicingState(b, issuedInvoices);
      const matchingDrafts = drafts
        .filter((d) => d.bookingId === b.id)
        .sort((a, c) => (c.updatedAt || c.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
      const existingDraft =
        invoicingState.billingStatus === 'partial'
          ? matchingDrafts.find((d) => d.invoiceKind === INVOICE_KINDS.FINAL) || matchingDrafts[0] || null
          : matchingDrafts[0] || null;
      const checkInStr = String(b.checkIn || '').slice(0, 10);
      const checkOutStr = String(b.checkOut || '').slice(0, 10);
      const isHistorical = Boolean(checkInStr && checkInStr < billingStartDate);
      const crossesBillingStartDate = Boolean(
        checkInStr && checkOutStr && checkInStr < billingStartDate && checkOutStr > billingStartDate
      );
      const hasPreStartAdvance = Boolean(
        b.hasPreStartAdvance ||
        (b.payments || []).some(
          (p) => p.movementType === 'payment' && !p.isReversed && p.paymentDate && p.paymentDate < billingStartDate
        )
      );
      const requiresBoundaryReview = crossesBillingStartDate || (!isHistorical && hasPreStartAdvance);
      const hasActiveDraftForPending =
        invoicingState.billingStatus === 'partial'
          ? matchingDrafts.some((d) => d.invoiceKind === INVOICE_KINDS.FINAL)
          : matchingDrafts.length > 0;
      const cust = b.customerDefaults || {};
      const simplifiedLimitEur =
        Number(fiscalConfig?.defaults?.simplifiedLimitEur) === 400
          ? 400
          : DEFAULT_SIMPLIFIED_LIMIT_EUR;
      const effectiveFormat = resolveDefaultInvoiceFormat({
        totalAmount: b.totalAmount || 0,
        simplifiedLimitEur,
        configuredDefault: fiscalConfig?.defaults?.invoiceFormat || INVOICE_FORMATS.SIMPLIFIED
      });
      const hasCompleteCustomerFiscalData =
        effectiveFormat === INVOICE_FORMATS.SIMPLIFIED
          ? true
          : Boolean(
              cust.name?.trim() &&
              cust.taxId?.trim() &&
              cust.address?.trim() &&
              cust.postalCode?.trim() &&
              cust.city?.trim() &&
              cust.province?.trim()
            );
      const economicSummary = getBookingEconomicSummary(b);
      return {
        ...b,
        invoicingState,
        economicSummary,
        effectiveDefaultFormat: effectiveFormat,
        existingDraft,
        hasDraft: Boolean(existingDraft),
        hasActiveDraftForPending,
        hasCompleteCustomerFiscalData,
        isHistorical,
        crossesBillingStartDate,
        hasPreStartAdvance,
        requiresBoundaryReview
      };
    });
  }, [allBookings, issuedInvoices, drafts, billingStartDate, fiscalConfig?.defaults?.invoiceFormat, fiscalConfig?.defaults?.simplifiedLimitEur]);

  // Todas las reservas activas sin facturar completamente (para KPIs económicos, incluyendo las que tienen borrador)
  const allActiveUninvoicedBookings = useMemo(
    () => bookingsWithState.filter((b) => !b.isHistorical && b.invoicingState.billingStatus !== 'invoiced'),
    [bookingsWithState]
  );

  // MEJ-02: Reservas en pestaña Pendientes (excluye las que ya tienen borrador activo para evitar duplicación)
  const activePendingBookings = useMemo(
    () => allActiveUninvoicedBookings.filter((b) => !b.hasActiveDraftForPending),
    [allActiveUninvoicedBookings]
  );

  // Reservas históricas anteriores a la fecha de inicio (consulta excepcional, nunca marcadas automáticamente)
  const historicalBookings = useMemo(
    () => bookingsWithState.filter((b) => b.isHistorical),
    [bookingsWithState]
  );

  // Reservas para revisión individual (estancias que atraviesan la fecha de inicio o con anticipo previo al alta)
  const boundaryReviewBookings = useMemo(
    () => bookingsWithState.filter((b) => b.requiresBoundaryReview),
    [bookingsWithState]
  );

  const matchesCommonFilters = (item, dateField = 'checkIn') => {
    if (houseFilter !== 'all' && item.houseId !== houseFilter) return false;
    if (channelFilter !== 'all' && item.channelId !== channelFilter) return false;

    const itemDate = item[dateField] || item.issueDate || item.checkIn || '';
    if (dateFrom && itemDate && itemDate < dateFrom) return false;
    if (dateTo && itemDate && itemDate > dateTo) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const haystack = [
        item.guestName,
        item.customer?.name,
        item.customer?.taxId,
        item.reference,
        item.bookingReference,
        item.simNumber
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  };

  const allFilteredUninvoiced = useMemo(() => {
    const list = activePendingBookings.filter((b) => matchesCommonFilters(b, 'checkIn'));
    return [...list].sort((a, b) => {
      switch (pendingSort) {
        case 'checkIn_desc':
          return (b.checkIn || '').localeCompare(a.checkIn || '');
        case 'checkOut_asc':
          return (a.checkOut || '').localeCompare(b.checkOut || '');
        case 'amount_desc':
          return b.invoicingState.pendingAmount - a.invoicingState.pendingAmount;
        case 'amount_asc':
          return a.invoicingState.pendingAmount - b.invoicingState.pendingAmount;
        case 'oldest':
          return (a.createdAt || a.checkIn || '').localeCompare(b.createdAt || b.checkIn || '');
        case 'checkIn_asc':
        default:
          return (a.checkIn || '').localeCompare(b.checkIn || '');
      }
    });
  }, [activePendingBookings, houseFilter, channelFilter, dateFrom, dateTo, searchQuery, pendingSort]);

  const allFilteredHistorical = useMemo(() => {
    const list = historicalBookings.filter((b) => matchesCommonFilters(b, 'checkIn'));
    return [...list].sort((a, b) => (b.checkIn || '').localeCompare(a.checkIn || ''));
  }, [historicalBookings, houseFilter, channelFilter, dateFrom, dateTo, searchQuery]);

  const allFilteredBoundaryReview = useMemo(() => {
    const list = boundaryReviewBookings.filter((b) => matchesCommonFilters(b, 'checkIn'));
    return [...list].sort((a, b) => (a.checkIn || '').localeCompare(b.checkIn || ''));
  }, [boundaryReviewBookings, houseFilter, channelFilter, dateFrom, dateTo, searchQuery]);

  const pendingStatusCounts = useMemo(() => {
    let normal = 0;
    let deferred = 0;
    let nonBillable = 0;
    for (const b of allFilteredUninvoiced) {
      const st = b.billingClassification?.status || 'normal';
      if (st === 'deferred') deferred += 1;
      else if (st === 'non_billable') nonBillable += 1;
      else normal += 1;
    }
    return {
      normal,
      deferred,
      nonBillable,
      all: allFilteredUninvoiced.length,
      boundary: allFilteredBoundaryReview.length,
      historical: allFilteredHistorical.length
    };
  }, [allFilteredUninvoiced, allFilteredBoundaryReview, allFilteredHistorical]);

  const filteredPending = useMemo(() => {
    if (pendingViewFilter === 'historical') return allFilteredHistorical;
    if (pendingViewFilter === 'boundary') return allFilteredBoundaryReview;
    if (pendingViewFilter === 'all') return allFilteredUninvoiced;
    return allFilteredUninvoiced.filter((b) => {
      const st = b.billingClassification?.status || 'normal';
      if (pendingViewFilter === 'deferred') return st === 'deferred';
      if (pendingViewFilter === 'non_billable') return st === 'non_billable';
      return st === 'normal';
    });
  }, [allFilteredUninvoiced, allFilteredHistorical, allFilteredBoundaryReview, pendingViewFilter]);

  // MEJ-02: Indicadores económicos pendientes incluyen TODAS las reservas activas sin facturar (con o sin borrador)
  const allFilteredActiveUninvoicedForKpi = useMemo(
    () => allActiveUninvoicedBookings.filter((b) => matchesCommonFilters(b, 'checkIn')),
    [allActiveUninvoicedBookings, houseFilter, channelFilter, dateFrom, dateTo, searchQuery]
  );

  // Las operaciones pendientes de aclaración fiscal conservan su importe en el contador;
  // las justificadamente no facturables (sin cobros efectivos ni facturas emitidas) se descuentan.
  const totalPendingAmount = useMemo(() => {
    let cents = 0;
    for (const b of allFilteredActiveUninvoicedForKpi) {
      const clsStatus = b.billingClassification?.status || 'normal';
      if (clsStatus === 'non_billable' && (b.totalCollected || 0) <= 0 && b.invoicingState.invoicedAmount <= 0) {
        continue;
      }
      const c = eurosToCents(b.invoicingState.pendingAmount);
      if (!Number.isNaN(c)) cents += c;
    }
    return centsToEuros(cents);
  }, [allFilteredActiveUninvoicedForKpi]);

  // Subtotal informativo de la vista filtrada actual (no altera los totales fiscales generales)
  const filteredViewSubtotal = useMemo(() => {
    let cents = 0;
    for (const b of filteredPending) {
      const c = eurosToCents(b.invoicingState?.pendingAmount ?? b.totalAmount ?? 0);
      if (!Number.isNaN(c)) cents += c;
    }
    return centsToEuros(cents);
  }, [filteredPending]);

  const handleRecoverBooking = async (booking) => {
    if (recoveringBookingId) return;
    setRecoveringBookingId(booking.id);
    setOpenMenuBookingId(null);
    try {
      await setBookingClassificationApi({
        bookingId: booking.id,
        classification: 'normal'
      });
      await loadBookings();
      setActiveTab('pending');
      setPendingViewFilter('pending');
      showTemporaryFeedback(`Reserva ${booking.reference} recuperada en pendientes de facturación.`);
    } catch (err) {
      setBookingsError(err?.message || 'No se pudo recuperar la facturación de la reserva.');
    } finally {
      setRecoveringBookingId(null);
    }
  };

  const filteredDrafts = useMemo(
    () =>
      drafts
        .filter((d) => matchesCommonFilters(d, 'issueDate'))
        .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')),
    [drafts, houseFilter, channelFilter, dateFrom, dateTo, searchQuery]
  );

  // Años disponibles dinámicamente en Emitidas
  const availableIssuedYears = useMemo(() => {
    const years = new Set(['2026', '2027']);
    for (const inv of issuedInvoices) {
      const y = (inv.issueDate || inv.operationDate || '').slice(0, 4);
      if (/^\d{4}$/.test(y)) years.add(y);
    }
    return [...years].sort((a, b) => b.localeCompare(a));
  }, [issuedInvoices]);

  // Historial de facturas confirmadas (snapshots) con filtros combinables y ordenación (F4.1)
  const filteredIssued = useMemo(() => {
    return issuedInvoices
      .filter((inv) => {
        if (!matchesCommonFilters(inv, 'issueDate')) return false;
        const dateStr = inv.issueDate || inv.operationDate || '';
        const y = dateStr.slice(0, 4);
        const m = Number(dateStr.slice(5, 7));
        if (issuedYear !== 'all' && y !== String(issuedYear)) return false;
        if (issuedQuarter !== 'all' && `Q${Math.ceil(m / 3)}` !== issuedQuarter) return false;
        if (issuedKind !== 'all' && inv.invoiceKind !== issuedKind) return false;
        return true;
      })
      .sort((a, b) => {
        switch (issuedSort) {
          case 'issueDate_asc': {
            const c = (a.issueDate || '').localeCompare(b.issueDate || '');
            return c !== 0 ? c : (a.simNumber || '').localeCompare(b.simNumber || '');
          }
          case 'number_asc':
            return (a.simNumber || '').localeCompare(b.simNumber || '');
          case 'number_desc':
            return (b.simNumber || '').localeCompare(a.simNumber || '');
          case 'customer_asc':
            return (a.customer?.name || '').localeCompare(b.customer?.name || '', 'es');
          case 'customer_desc':
            return (b.customer?.name || '').localeCompare(a.customer?.name || '', 'es');
          case 'amount_desc':
            return Number(b.totalAmount || 0) - Number(a.totalAmount || 0);
          case 'amount_asc':
            return Number(a.totalAmount || 0) - Number(b.totalAmount || 0);
          case 'issueDate_desc':
          default: {
            const c = (b.issueDate || '').localeCompare(a.issueDate || '');
            return c !== 0 ? c : (b.simNumber || '').localeCompare(a.simNumber || '');
          }
        }
      });
  }, [
    issuedInvoices,
    houseFilter,
    channelFilter,
    dateFrom,
    dateTo,
    searchQuery,
    issuedYear,
    issuedQuarter,
    issuedKind,
    issuedSort
  ]);

  const filteredIssuedIdSet = useMemo(() => new Set(filteredIssued.map((i) => i.id)), [filteredIssued]);
  const selectedVisibleIds = useMemo(
    () => selectedIssuedIds.filter((id) => filteredIssuedIdSet.has(id)),
    [selectedIssuedIds, filteredIssuedIdSet]
  );
  const allFilteredSelected =
    filteredIssued.length > 0 && selectedVisibleIds.length === filteredIssued.length;

  const toggleSelectIssued = (id) => {
    setSelectedIssuedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIssuedIds((prev) => prev.filter((id) => !filteredIssuedIdSet.has(id)));
    } else {
      setSelectedIssuedIds((prev) => [...new Set([...prev, ...filteredIssued.map((i) => i.id)])]);
    }
  };

  const kpiTotals = useMemo(
    () => computeFiscalSummary(filteredIssued, { houseId: 'all', year: 'all', quarter: 'all' }),
    [filteredIssued]
  );

  const effectiveSummaryHouse = summaryHouse !== 'all' ? summaryHouse : houseFilter;
  const effectiveSummaryChannel = summaryChannel !== 'all' ? summaryChannel : channelFilter;
  const fiscalSummary = useMemo(
    () =>
      computeFiscalSummary(issuedInvoices, {
        houseId: effectiveSummaryHouse,
        channelId: effectiveSummaryChannel,
        year: summaryYear,
        quarter: summaryQuarter,
        dateBasis: summaryDateBasis
      }),
    [issuedInvoices, effectiveSummaryHouse, effectiveSummaryChannel, summaryYear, summaryQuarter, summaryDateBasis]
  );

  const showTemporaryFeedback = (message, durationMs = 4500) => {
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
    }
    setSimFeedback(message);
    feedbackTimerRef.current = setTimeout(() => {
      setSimFeedback('');
      feedbackTimerRef.current = null;
    }, durationMs);
  };

  // Relación entre facturas originales y sus rectificativas confirmadas (F4.2)
  const rectificationsByOriginal = useMemo(() => {
    const map = new Map();
    for (const inv of issuedInvoices) {
      if (inv.invoiceKind !== INVOICE_KINDS.RECTIFYING || !inv.rectifiedDocumentId) continue;
      const list = map.get(inv.rectifiedDocumentId) || [];
      list.push(inv);
      map.set(inv.rectifiedDocumentId, list);
    }
    return map;
  }, [issuedInvoices]);

  const computeRectifiableSummary = useCallback(
    (origInv) => {
      if (!origInv) return null;
      const rects = rectificationsByOriginal.get(origInv.id) || [];
      const baseCents =
        eurosToCents(origInv.taxBase || 0) +
        rects.reduce((acc, r) => acc + eurosToCents(r.taxBase || 0), 0);
      const vatCents =
        eurosToCents(origInv.vatAmount || 0) +
        rects.reduce((acc, r) => acc + eurosToCents(r.vatAmount || 0), 0);
      const totalCents =
        eurosToCents(origInv.totalAmount || 0) +
        rects.reduce((acc, r) => acc + eurosToCents(r.totalAmount || 0), 0);
      return {
        count: rects.length,
        rectifications: rects,
        base: centsToEuros(baseCents),
        vat: centsToEuros(vatCents),
        total: centsToEuros(totalCents)
      };
    },
    [rectificationsByOriginal]
  );

  const openModalForBooking = (booking) => {
    setModalState({
      isOpen: true,
      booking,
      draft: null,
      rectifyingInvoice: null,
      rectifiableSummary: null,
      readOnlyPreview: false
    });
  };

  const openModalForDraft = (draft) => {
    if (draft.invoiceKind === INVOICE_KINDS.RECTIFYING && draft.rectifiedDocumentId) {
      const orig = issuedInvoices.find((i) => i.id === draft.rectifiedDocumentId) || null;
      setModalState({
        isOpen: true,
        booking: null,
        draft,
        rectifyingInvoice: orig,
        rectifiableSummary: computeRectifiableSummary(orig),
        readOnlyPreview: false
      });
      return;
    }
    const originBooking = bookingsWithState.find((b) => b.id === draft.bookingId) || null;
    setModalState({
      isOpen: true,
      booking: originBooking,
      draft,
      rectifyingInvoice: null,
      rectifiableSummary: null,
      readOnlyPreview: false
    });
  };

  const openModalForRectification = (originalInvoice) => {
    setModalState({
      isOpen: true,
      booking: null,
      draft: null,
      rectifyingInvoice: originalInvoice,
      rectifiableSummary: computeRectifiableSummary(originalInvoice),
      readOnlyPreview: false
    });
  };

  const openReadOnlyPreview = (invoice) => {
    // Usar exclusivamente los snapshots originales persistidos de la factura confirmada
    setModalState({
      isOpen: true,
      booking: null,
      draft: invoice,
      rectifyingInvoice: null,
      rectifiableSummary: null,
      readOnlyPreview: true
    });
  };

  const closeModal = () => {
    setModalState({
      isOpen: false,
      booking: null,
      draft: null,
      rectifyingInvoice: null,
      rectifiableSummary: null,
      readOnlyPreview: false
    });
  };

  // MEJ-01: Guardar datos fiscales del cliente independientemente de la creación de borradores
  const handleSaveCustomer = async ({ bookingId, customer }) => {
    const result = await saveBookingCustomerApi({ bookingId, customer });
    await loadBookings();
    showTemporaryFeedback('Datos fiscales del cliente guardados correctamente.', 4000);
    return result;
  };

  // F2.5: Guardar o editar borrador de forma persistente en STAGING (con cálculo y deduplicación en servidor)
  const handleSaveDraft = async (payload) => {
    const saved = await saveDraftApi(payload);
    setDrafts((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      if (exists) {
        return prev.map((d) => (d.id === saved.id ? saved : d));
      }
      return [saved, ...prev];
    });
    setDraftsError('');
    await loadBookings();
    closeModal();
    setActiveTab('drafts');
    const completeness = evaluateDraftCompleteness(saved);
    showTemporaryFeedback(
      completeness.isComplete
        ? fiscalRuntime.isProductionFiscal
          ? 'Borrador guardado con datos completos (sin numeración ni validez fiscal).'
          : 'Borrador guardado en STAGING con datos completos (sin numeración ni validez fiscal).'
        : fiscalRuntime.isProductionFiscal
          ? `Borrador guardado (datos incompletos: faltan ${completeness.missingFields.join(', ')}).`
          : `Borrador guardado en STAGING (datos incompletos: faltan ${completeness.missingFields.join(', ')}).`,
      4500
    );
  };

  // F3.1: Confirmación atómica de factura de prueba + generación y guardado de PDF en STAGING
  const handleConfirmSimulation = async (payload) => {
    if (confirmLockRef.current) return;
    confirmLockRef.current = true;
    try {
      const { invoice, pdfOk, pdfError } = await issueTestInvoiceApi(payload);
      setIssuedInvoices((prev) => [invoice, ...prev.filter((i) => i.id !== invoice.id)]);
      setDrafts((prev) => prev.filter((d) => d.id !== payload.id && d.id !== invoice.id));
      setIssuedError('');
      loadBookings();
      closeModal();
      setActiveTab('issued');
      showTemporaryFeedback(
        pdfOk
          ? fiscalRuntime.isProductionFiscal
            ? `Factura ${invoice.simNumber} confirmada y PDF generado correctamente.`
            : `Factura de prueba ${invoice.simNumber} confirmada y PDF generado correctamente en STAGING (sin validez fiscal).`
          : fiscalRuntime.isProductionFiscal
            ? `Factura ${invoice.simNumber} confirmada, pero falló el PDF (${pdfError || 'error'}). Puedes pulsar «Reintentar PDF» sin emitir otra factura.`
            : `Factura de prueba ${invoice.simNumber} confirmada, pero falló el PDF (${pdfError || 'error'}). Puedes pulsar «Reintentar PDF» sin emitir otra factura.`,
        6500
      );
    } finally {
      confirmLockRef.current = false;
    }
  };

  const handleOpenInvoicePdf = async (inv, { download = false } = {}) => {
    if (pdfActionDocId) return;
    setPdfActionDocId(inv.id);
    setIssuedError('');
    try {
      const { signedUrl, filename } = await getInvoicePdfUrlApi(inv.id, { download });
      if (download) {
        const a = document.createElement('a');
        a.href = signedUrl;
        a.download = filename || `${inv.simNumber}.pdf`;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        window.open(signedUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setIssuedError(err?.message || 'No se pudo abrir el PDF de la factura.');
    } finally {
      setPdfActionDocId(null);
    }
  };

  const handleDownloadSelectedZip = async () => {
    if (isDownloadingZip || selectedVisibleIds.length === 0) return;
    setIsDownloadingZip(true);
    setIssuedError('');
    try {
      const { blob, filename } = await downloadInvoicesZipApi(selectedVisibleIds);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showTemporaryFeedback(
        `Archivo ZIP descargado con ${selectedVisibleIds.length} ${selectedVisibleIds.length === 1 ? 'factura original' : 'facturas originales'}.`,
        4000
      );
    } catch (err) {
      setIssuedError(err?.message || 'No se pudo descargar el archivo ZIP.');
    } finally {
      setIsDownloadingZip(false);
    }
  };

  const handleExportFilteredCsv = () => {
    if (filteredIssued.length === 0) return;
    const csvContent = buildIssuedInvoicesCsv(filteredIssued, {
      getHouseName,
      getChannelName
    });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const today = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `historial-facturas-prueba-${today}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showTemporaryFeedback(
      `Exportado CSV compatible con Excel con ${filteredIssued.length} ${filteredIssued.length === 1 ? 'factura' : 'facturas'}.`,
      3500
    );
  };

  const getSummaryPeriodTag = () => {
    const y = summaryYear === 'all' ? 'todos' : summaryYear;
    const q = summaryQuarter === 'all' ? 'anual' : summaryQuarter;
    return `${y}-${q}`;
  };

  const buildSummaryCsvFiles = () => {
    const tag = getSummaryPeriodTag();
    const houseLabel =
      effectiveSummaryHouse === 'all' ? 'Todas las casas' : getHouseName(effectiveSummaryHouse);
    const channelLabel =
      effectiveSummaryChannel === 'all'
        ? 'Todos los canales'
        : getChannelName(effectiveSummaryChannel);
    const invoicesCsv = buildIssuedInvoicesCsv(fiscalSummary.filteredInvoices, {
      getHouseName,
      getChannelName
    });
    const summaryCsv = buildFiscalSummaryCsv(fiscalSummary, {
      year: summaryYear,
      quarter: summaryQuarter,
      houseLabel,
      channelLabel,
      dateBasis: summaryDateBasis,
      getHouseName
    });
    return {
      tag,
      invoicesCsvName: `registro-facturas-prueba-${tag}.csv`,
      invoicesCsv,
      summaryCsvName: `resumen-fiscal-prueba-${tag}.csv`,
      summaryCsv
    };
  };

  const triggerCsvDownload = (content, filename) => {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleExportSummaryInvoicesCsv = () => {
    const { invoicesCsv, invoicesCsvName } = buildSummaryCsvFiles();
    triggerCsvDownload(invoicesCsv, invoicesCsvName);
    showTemporaryFeedback(
      `Exportado registro CSV del periodo (${fiscalSummary.documentsCount} facturas, sin validez fiscal).`,
      3500
    );
  };

  const handleExportSummaryBreakdownCsv = () => {
    const { summaryCsv, summaryCsvName } = buildSummaryCsvFiles();
    triggerCsvDownload(summaryCsv, summaryCsvName);
    showTemporaryFeedback('Exportado CSV de resumen fiscal desglosado (sin validez fiscal).', 3500);
  };

  const handleExportVatRegisterCsv = () => {
    const tag = getSummaryPeriodTag();
    const csv = buildVatRegisterCsv(fiscalSummary.filteredInvoices, {
      issuer: fiscalConfig?.issuer || {},
      getHouseName
    });
    triggerCsvDownload(csv, `libro-registro-iva-prueba-${tag}.csv`);
    showTemporaryFeedback(
      `Exportado borrador CSV de Libro Registro de Facturas Expedidas (${fiscalSummary.documentsCount} facturas, sin validez fiscal).`,
      4000
    );
  };

  const handleDownloadSummaryZip = async () => {
    if (isDownloadingSummaryZip) return;
    setIsDownloadingSummaryZip(true);
    setIssuedError('');
    try {
      const { tag, invoicesCsvName, invoicesCsv, summaryCsvName, summaryCsv } = buildSummaryCsvFiles();
      const ids = fiscalSummary.filteredInvoices.map((i) => i.id);
      const { blob, filename } = await downloadInvoicesZipApi(ids, {
        extraFiles: [
          { name: invoicesCsvName, content: invoicesCsv },
          { name: summaryCsvName, content: summaryCsv }
        ],
        zipName: `documentacion-gestoria-prueba-${tag}.zip`
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showTemporaryFeedback(
        `ZIP de gestoría descargado (${ids.length} PDFs originales + 2 CSVs del periodo).`,
        4500
      );
    } catch (err) {
      setIssuedError(err?.message || 'No se pudo descargar el paquete ZIP del periodo.');
    } finally {
      setIsDownloadingSummaryZip(false);
    }
  };

  const handleRetryInvoicePdf = async (inv) => {
    if (pdfActionDocId) return;
    setPdfActionDocId(inv.id);
    setIssuedError('');
    try {
      const { invoice, pdfOk, pdfError } = await retryInvoicePdfApi(inv.id);
      setIssuedInvoices((prev) => prev.map((i) => (i.id === invoice.id ? invoice : i)));
      if (pdfOk) {
        showTemporaryFeedback(`PDF generado correctamente para ${invoice.simNumber}.`, 4500);
      } else {
        setIssuedError(pdfError || 'No se pudo regenerar el PDF.');
      }
    } catch (err) {
      setIssuedError(err?.message || 'No se pudo reintentar la generación del PDF.');
    } finally {
      setPdfActionDocId(null);
    }
  };

  const handleConfirmDeleteDraft = async (draftId) => {
    if (deletingDraftId) return;
    setDeletingDraftId(draftId);
    setDraftsError('');
    try {
      await deleteDraftApi(draftId);
      setDrafts((prev) => prev.filter((d) => d.id !== draftId));
      setPendingDeleteDraftId(null);
      showTemporaryFeedback(
        fiscalRuntime.isProductionFiscal
          ? 'Borrador eliminado correctamente.'
          : 'Borrador eliminado correctamente de STAGING.',
        3500
      );
    } catch (err) {
      setDraftsError(err?.message || 'No se pudo eliminar el borrador.');
    } finally {
      setDeletingDraftId(null);
    }
  };

  const modalAdvanceFromHistory = useMemo(() => {
    const bId = modalState.draft?.bookingId || modalState.booking?.id;
    if (!bId) return 0;
    const found = bookingsWithState.find((b) => b.id === bId);
    return found?.invoicingState?.advanceInvoiced || 0;
  }, [modalState, bookingsWithState]);

  const cardStyle = {
    backgroundColor: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    padding: '1rem',
    boxShadow: 'var(--shadow-sm)'
  };

  const filterInputStyle = {
    padding: '0.48rem 0.68rem',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--color-border)',
    fontSize: '0.84rem',
    backgroundColor: 'white',
    color: 'var(--color-text)',
    width: '100%'
  };

  const activeFiltersCount = [
    houseFilter !== 'all',
    channelFilter !== 'all',
    Boolean(dateFrom),
    Boolean(dateTo)
  ].filter(Boolean).length;

  return (
    <div className="inv-page">
      {/* Cabecera */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h1 style={{ fontSize: '1.55rem', fontWeight: 800, color: 'var(--color-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <FileText size={25} color="var(--color-primary)" />
            Facturación
          </h1>
          <p style={{ fontSize: '0.86rem', color: 'var(--color-text-muted)', marginTop: '0.2rem', marginBottom: 0 }}>
            Preparación asistida, cálculo de IVA y resumen fiscal para Gredos y Valles.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsConfigOpen(true)}
          data-testid="open-fiscal-config-btn"
          style={{
            padding: '0.52rem 0.9rem',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-border)',
            backgroundColor: 'white',
            color: 'var(--color-primary)',
            fontWeight: 600,
            fontSize: '0.82rem',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
            minHeight: '38px'
          }}
        >
          <Settings size={15} /> Configuración fiscal
        </button>
      </div>

      {/* Aviso de entorno (STAGING o Producción con emisión bloqueada) */}
      {!fiscalRuntime.isProductionFiscal ? (
        <div
          data-testid="simulation-banner"
          style={{
            backgroundColor: '#fef3c7',
            border: '1.5px solid #f59e0b',
            borderRadius: 'var(--radius-md)',
            padding: '0.72rem 0.95rem',
            color: '#92400e',
            fontWeight: 700,
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.55rem'
          }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0 }} />
          <span>ENTORNO DE PRUEBAS (STAGING) — Datos fiscales ficticios. No se emiten ni numeran facturas fiscales reales.</span>
        </div>
      ) : !fiscalRuntime.fiscalEmissionEnabled ? (
        <div
          data-testid="production-locked-banner"
          style={{
            backgroundColor: '#fffbeb',
            border: '1.5px solid #f59e0b',
            borderRadius: 'var(--radius-md)',
            padding: '0.72rem 0.95rem',
            color: '#92400e',
            fontWeight: 700,
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.55rem'
          }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0 }} />
          <span>Emisión fiscal temporalmente desactivada. Puedes preparar y guardar borradores</span>
        </div>
      ) : null}

      {configError && (
        <div
          role="alert"
          data-testid="config-load-error"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fca5a5',
            borderRadius: 'var(--radius-sm)',
            padding: '0.62rem 0.95rem',
            color: '#991b1b',
            fontSize: '0.84rem',
            fontWeight: 600
          }}
        >
          {configError}
        </div>
      )}

      {bookingsError && (
        <div
          role="alert"
          data-testid="bookings-load-error"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fca5a5',
            borderRadius: 'var(--radius-sm)',
            padding: '0.68rem 0.95rem',
            color: '#991b1b',
            fontSize: '0.84rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap'
          }}
        >
          <span>{bookingsError}</span>
          <button
            type="button"
            onClick={loadBookings}
            data-testid="retry-bookings-btn"
            style={{
              padding: '0.35rem 0.72rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid #dc2626',
              backgroundColor: 'white',
              color: '#991b1b',
              fontWeight: 700,
              fontSize: '0.78rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <RefreshCw size={13} /> Reintentar
          </button>
        </div>
      )}

      {draftsError && (
        <div
          role="alert"
          data-testid="drafts-load-error"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fca5a5',
            borderRadius: 'var(--radius-sm)',
            padding: '0.68rem 0.95rem',
            color: '#991b1b',
            fontSize: '0.84rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap'
          }}
        >
          <span>{draftsError}</span>
          <button
            type="button"
            onClick={loadDrafts}
            data-testid="retry-drafts-btn"
            style={{
              padding: '0.35rem 0.72rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid #dc2626',
              backgroundColor: 'white',
              color: '#991b1b',
              fontWeight: 700,
              fontSize: '0.78rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <RefreshCw size={13} /> Reintentar
          </button>
        </div>
      )}

      {issuedError && (
        <div
          role="alert"
          data-testid="issued-load-error"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fca5a5',
            borderRadius: 'var(--radius-sm)',
            padding: '0.68rem 0.95rem',
            color: '#991b1b',
            fontSize: '0.84rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap'
          }}
        >
          <span>{issuedError}</span>
          <button
            type="button"
            onClick={loadIssuedInvoices}
            data-testid="retry-issued-btn"
            style={{
              padding: '0.35rem 0.72rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid #dc2626',
              backgroundColor: 'white',
              color: '#991b1b',
              fontWeight: 700,
              fontSize: '0.78rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <RefreshCw size={13} /> Reintentar
          </button>
        </div>
      )}

      {simFeedback && (
        <div
          role="status"
          data-testid="sim-feedback"
          style={{
            backgroundColor: '#ecfdf5',
            border: '1px solid #6ee7b7',
            borderRadius: 'var(--radius-sm)',
            padding: '0.62rem 0.95rem',
            color: '#065f46',
            fontSize: '0.84rem',
            fontWeight: 600
          }}
        >
          {simFeedback}
        </div>
      )}

      {/* 5 Indicadores superiores (F1-MEJ-001 + F1-MEJ-009) */}
      <div className="inv-kpi-grid">
        <div style={cardStyle}>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            Reservas pendientes
          </div>
          <div data-testid="kpi-pending" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.2rem' }}>
            {pendingStatusCounts.normal + pendingStatusCounts.deferred}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            Borradores
          </div>
          <div data-testid="kpi-drafts" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--color-secondary)', marginTop: '0.2rem' }}>
            {filteredDrafts.length}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            Total facturado
          </div>
          <div data-testid="kpi-total" className="inv-money" style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.2rem' }}>
            {formatCurrencyES(kpiTotals.totalAmount)}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            IVA repercutido
          </div>
          <div data-testid="kpi-vat" className="inv-money" style={{ fontSize: '1.35rem', fontWeight: 800, color: '#b45309', marginTop: '0.2rem' }}>
            {formatCurrencyES(kpiTotals.vatAmount)}
          </div>
        </div>

        <div className="inv-kpi-card--full-mobile" style={{ ...cardStyle, borderLeft: '4px solid #0284c7' }}>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            Pendiente de facturar
          </div>
          <div data-testid="kpi-pending-amount" className="inv-money" style={{ fontSize: '1.35rem', fontWeight: 800, color: '#0369a1', marginTop: '0.2rem' }}>
            {formatCurrencyES(totalPendingAmount)}
          </div>
        </div>
      </div>

      {/* Buscador siempre accesible + Filtros desplegables en móvil (F1-MEJ-009) */}
      <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
        <div style={{ display: 'flex', gap: '0.55rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: '180px' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)' }} />
            <input
              type="text"
              placeholder="Buscar cliente, NIF, ref. reserva o nº factura..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ ...filterInputStyle, paddingLeft: '2rem' }}
              data-testid="filter-search"
            />
          </div>
          <button
            type="button"
            className="inv-mobile-filters-toggle"
            onClick={() => setShowMobileFilters((v) => !v)}
            data-testid="toggle-mobile-filters-btn"
          >
            <SlidersHorizontal size={14} />
            Filtros{activeFiltersCount > 0 ? ` (${activeFiltersCount})` : ''}
          </button>
        </div>

        <div className={`inv-filters-grid ${showMobileFilters ? '' : 'inv-filters-collapsible--closed'}`}>
          <div>
            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
              Alojamiento
            </label>
            <select value={houseFilter} onChange={(e) => setHouseFilter(e.target.value)} style={filterInputStyle} data-testid="filter-house">
              <option value="all">Todas las casas</option>
              {HOUSES.map((h) => (
                <option key={h.id} value={h.id}>{getHouseName(h.id)}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
              Canal
            </label>
            <select value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)} style={filterInputStyle} data-testid="filter-channel">
              <option value="all">Todos los canales</option>
              {CHANNELS.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
              Desde
            </label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={filterInputStyle} />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
              Hasta
            </label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={filterInputStyle} />
          </div>
        </div>
      </div>

      {/* 4 Subpestañas (2x2 en móvil) */}
      <div className="inv-subtabs">
        {[
          { id: 'pending', label: `Pendientes (${pendingStatusCounts.normal})`, icon: Clock },
          { id: 'drafts', label: `Borradores (${filteredDrafts.length})`, icon: Edit3 },
          { id: 'issued', label: `${fiscalRuntime.isProductionFiscal ? 'Emitidas' : 'Emitidas simuladas'} (${filteredIssued.length})`, icon: CheckCircle2 },
          { id: 'summary', label: 'Resumen fiscal', icon: BarChart3 }
        ].map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'pending') {
                  setPendingViewFilter('pending');
                }
              }}
              data-testid={`subtab-${tab.id}`}
              className="inv-subtab-btn"
              style={{
                border: isActive ? 'none' : '1px solid var(--color-border)',
                backgroundColor: isActive ? 'var(--color-primary)' : 'white',
                color: isActive ? 'white' : 'var(--color-text)',
                fontWeight: isActive ? 700 : 600
              }}
            >
              <tab.icon size={15} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* 1. PENDIENTES (F1-MEJ-001) */}
      {activeTab === 'pending' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.55rem' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }} role="group" aria-label="Filtro de estado de reservas pendientes">
              {[
                { id: 'pending', label: `Pendientes de facturar (${pendingStatusCounts.normal})` },
                { id: 'deferred', label: `Pendientes de aclaración fiscal (${pendingStatusCounts.deferred})` },
                { id: 'non_billable', label: `No facturables (${pendingStatusCounts.nonBillable})` },
                { id: 'all', label: `Todas activas (${pendingStatusCounts.all})` },
                { id: 'boundary', label: `Revisión frontera (${pendingStatusCounts.boundary})` },
                { id: 'historical', label: `Históricas (< ${formatDateES(billingStartDate)}) (${pendingStatusCounts.historical})` }
              ].map((opt) => {
                const active = pendingViewFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setPendingViewFilter(opt.id);
                      setOpenMenuBookingId(null);
                    }}
                    data-testid={`pending-filter-${opt.id}`}
                    style={{
                      padding: '0.34rem 0.7rem',
                      borderRadius: '999px',
                      border: active ? '1.5px solid var(--color-primary)' : '1px solid var(--color-border)',
                      backgroundColor: active ? 'var(--color-primary)' : 'white',
                      color: active ? 'white' : 'var(--color-text-muted)',
                      fontWeight: active ? 700 : 600,
                      fontSize: '0.76rem',
                      cursor: 'pointer'
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <ArrowUpDown size={14} color="var(--color-text-muted)" />
              <select
                value={pendingSort}
                onChange={(e) => setPendingSort(e.target.value)}
                data-testid="pending-sort-select"
                style={{ ...filterInputStyle, width: 'auto', minWidth: '185px', padding: '0.38rem 0.6rem', fontSize: '0.8rem' }}
              >
                <option value="checkIn_asc">Fecha de entrada (próximas)</option>
                <option value="checkIn_desc">Fecha de entrada (lejanas)</option>
                <option value="checkOut_asc">Fecha de salida</option>
                <option value="amount_desc">Importe pendiente (mayor)</option>
                <option value="amount_asc">Importe pendiente (menor)</option>
                <option value="oldest">Antigüedad de reserva</option>
              </select>
            </div>
          </div>

          {(pendingViewFilter === 'deferred' || pendingViewFilter === 'non_billable') && filteredPending.length > 0 && (
            <div
              data-testid={`view-subtotal-${pendingViewFilter}`}
              style={{
                fontSize: '0.78rem',
                color: pendingViewFilter === 'non_billable' ? '#475569' : '#92400e',
                backgroundColor: pendingViewFilter === 'non_billable' ? '#f8fafc' : '#fffbeb',
                border: `1px solid ${pendingViewFilter === 'non_billable' ? '#cbd5e1' : '#fde68a'}`,
                borderRadius: 'var(--radius-sm)',
                padding: '0.5rem 0.8rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem'
              }}
            >
              <span>
                {pendingViewFilter === 'non_billable'
                  ? `Operaciones no facturables mostradas: ${filteredPending.length} · Importe original excluido de facturación:`
                  : `Operaciones pendientes de aclaración fiscal: ${filteredPending.length} · Importe bajo control fiscal:`}{' '}
                <strong className="inv-money">{formatCurrencyES(filteredViewSubtotal)}</strong>
              </span>
              <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>
                Subtotal informativo de esta vista (no altera los totales fiscales generales)
              </span>
            </div>
          )}

          {bookingsLoading ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal ? 'Cargando reservas...' : 'Cargando reservas desde STAGING...'}
            </div>
          ) : bookingsError ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: '#991b1b', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal
                ? 'No se han podido recuperar las reservas. Pulsa «Reintentar» para volver a intentarlo.'
                : 'No se han podido recuperar las reservas de STAGING. Pulsa «Reintentar» para volver a intentarlo.'}
            </div>
          ) : filteredPending.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {pendingViewFilter === 'historical'
                ? `No hay reservas históricas anteriores al ${formatDateES(billingStartDate)} para los filtros seleccionados.`
                : pendingViewFilter === 'boundary'
                  ? `No hay estancias que atraviesen el ${formatDateES(billingStartDate)} ni anticipos previos al alta fiscal para los filtros seleccionados.`
                  : pendingViewFilter === 'deferred'
                    ? 'No hay reservas pendientes de aclaración fiscal para los filtros seleccionados.'
                    : pendingViewFilter === 'non_billable'
                      ? 'No hay reservas marcadas como no facturables para los filtros seleccionados.'
                      : `No hay reservas pendientes de facturar con entrada desde el ${formatDateES(billingStartDate)} para los filtros seleccionados.`}
            </div>
          ) : (
            filteredPending.map((b) => {
              const st = b.invoicingState;
              const houseColor = getHouseColor(b.houseId);
              const isAmountPending = Boolean(b.needsAmountCompletion || st.totalAmount <= 0);
              const cls = b.billingClassification || { status: 'normal' };
              const isDeferred = cls.status === 'deferred';
              const isNonBillable = cls.status === 'non_billable';
              const hasIssued = st.invoicedAmount > 0;
              const isMenuOpen = openMenuBookingId === b.id;
              return (
                <div
                  key={b.id}
                  className="inv-card-row"
                  style={{
                    ...cardStyle,
                    borderLeft: `4px solid ${isNonBillable ? '#64748b' : isDeferred ? '#d97706' : houseColor}`,
                    backgroundColor: isNonBillable ? '#f8fafc' : 'var(--color-surface)'
                  }}
                >
                  <div style={{ flex: 1, minWidth: '220px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.96rem', color: 'var(--color-text)' }}>{b.guestName}</strong>
                      <span style={{ fontSize: '0.73rem', fontFamily: 'monospace', backgroundColor: 'var(--color-background)', padding: '2px 7px', borderRadius: '6px', color: 'var(--color-text-muted)' }}>
                        {b.reference}
                      </span>
                      <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: HOUSE_COLORS[b.houseId]?.soft || '#f8fafc', color: houseColor, padding: '2px 8px', borderRadius: '999px', border: `1px solid ${houseColor}33` }}>
                        {getHouseName(b.houseId)}
                      </span>
                      {b.isHistorical && (
                        <span
                          data-testid={`badge-historical-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#f1f5f9', color: '#475569', padding: '2px 8px', borderRadius: '999px', border: '1px solid #cbd5e1' }}
                        >
                          Histórica (&lt; {formatDateES(billingStartDate)})
                        </span>
                      )}
                      {b.crossesBillingStartDate && (
                        <span
                          data-testid={`badge-crosses-boundary-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#ffedd5', color: '#9a3412', padding: '2px 8px', borderRadius: '999px', border: '1px solid #fb923c' }}
                        >
                          Atraviesa inicio facturación · Revisión individual
                        </span>
                      )}
                      {b.hasPreStartAdvance && (
                        <span
                          data-testid={`badge-pre-start-advance-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#ede9fe', color: '#5b21b6', padding: '2px 8px', borderRadius: '999px', border: '1px solid #a78bfa' }}
                        >
                          Anticipo/cobro previo al alta fiscal · Revisión individual
                        </span>
                      )}
                      {isDeferred && (
                        <span
                          data-testid={`badge-deferred-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px', border: '1px solid #f59e0b' }}
                        >
                          Pendiente de aclaración fiscal
                        </span>
                      )}
                      {isNonBillable && (
                        <span
                          data-testid={`badge-non-billable-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#e2e8f0', color: '#334155', padding: '2px 8px', borderRadius: '999px', border: '1px solid #cbd5e1' }}
                        >
                          No facturable
                        </span>
                      )}
                      {isAmountPending && !isNonBillable && (
                        <span
                          data-testid={`pending-amount-badge-${b.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px', border: '1px solid #fcd34d' }}
                        >
                          Importe pendiente de completar
                        </span>
                      )}
                      {st.billingStatus === 'partial' && (
                        <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px' }}>
                          Facturada parcialmente
                        </span>
                      )}
                      {!isNonBillable && !b.isHistorical && (
                        b.effectiveDefaultFormat === INVOICE_FORMATS.SIMPLIFIED ? (
                          <span
                            data-testid={`badge-simplified-default-${b.id}`}
                            style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#f0fdf4', color: '#166534', padding: '2px 8px', borderRadius: '999px' }}
                          >
                            Simplificada
                          </span>
                        ) : b.hasCompleteCustomerFiscalData ? (
                          <span
                            data-testid={`badge-customer-complete-${b.id}`}
                            style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '999px' }}
                          >
                            Datos fiscales completos
                          </span>
                        ) : (
                          <span
                            data-testid={`badge-customer-missing-${b.id}`}
                            style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px' }}
                          >
                            Faltan datos fiscales
                          </span>
                        )
                      )}
                      {b.hasDraft && (
                        <span style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '999px' }}>
                          Continuar borrador
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: '0.81rem', color: 'var(--color-text-muted)', marginTop: '0.28rem' }}>
                      Estancia: <strong>{formatDateES(b.checkIn)}</strong> a <strong>{formatDateES(b.checkOut)}</strong> ({b.nights} {b.nights === 1 ? 'noche' : 'noches'}) · {getChannelName(b.channelId)}
                    </div>

                    {(isDeferred || isNonBillable) && (
                      <div
                        style={{
                          fontSize: '0.76rem',
                          color: isNonBillable ? '#475569' : '#92400e',
                          backgroundColor: isNonBillable ? '#f1f5f9' : '#fffbeb',
                          border: `1px solid ${isNonBillable ? '#cbd5e1' : '#fde68a'}`,
                          borderRadius: '6px',
                          padding: '0.35rem 0.6rem',
                          marginTop: '0.35rem',
                          lineHeight: 1.38
                        }}
                      >
                        <strong>{cls.reasonLabel || (isNonBillable ? 'No facturable' : 'Pendiente de aclaración fiscal')}</strong>
                        {cls.reviewDate && <> · Revisión prevista: <strong>{formatDateES(cls.reviewDate)}</strong></>}
                        {cls.notes && <> — {cls.notes}</>}
                        <div style={{ fontSize: '0.7rem', opacity: 0.82, marginTop: '0.2rem' }}>
                          {cls.classifiedAt && <>Registrado el {formatDateES(cls.classifiedAt.slice(0, 10))}</>}
                          {cls.updatedBy && (
                            <>
                              {cls.classifiedAt ? ' · ' : ''}
                              Responsable: {cls.updatedBy === user?.id ? (user?.email || 'Administrador') : `Admin (${String(cls.updatedBy).slice(0, 8)})`}
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', fontSize: '0.81rem', marginTop: '0.35rem' }}>
                      <span>
                        {b.economicSummary?.isPlatformChannel ? 'Bruto alojamiento:' : 'Total reserva:'}{' '}
                        <strong className="inv-money">{formatCurrencyES(st.totalAmount)}</strong>
                      </span>
                      {b.economicSummary?.isPlatformChannel ? (
                        <>
                          <span>
                            Comisión {getChannelName(b.channelId)}:{' '}
                            <strong className="inv-money" style={{ color: '#9a3412' }}>
                              {formatCurrencyES(b.economicSummary.channelCommission)}
                            </strong>
                          </span>
                          <span>
                            Liquidación neta:{' '}
                            <strong className="inv-money" style={{ color: '#0369a1' }}>
                              {formatCurrencyES(b.economicSummary.netIncome)}
                            </strong>
                            {b.economicSummary.platformPayoutDate && (
                              <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                                {' '}({formatDateES(b.economicSummary.platformPayoutDate)})
                              </span>
                            )}
                          </span>
                        </>
                      ) : (
                        <span>
                          Anticipo solicitado: <strong className="inv-money">{formatCurrencyES(b.deposit || 0)}</strong>
                        </span>
                      )}
                      <span>
                        Cobrado cliente:{' '}
                        <strong className="inv-money" style={{ color: (b.totalCollected || 0) > 0 ? '#166534' : 'var(--color-text-muted)' }}>
                          {formatCurrencyES(b.totalCollected || 0)}
                        </strong>
                      </span>
                      <span>
                        Pendiente de facturar:{' '}
                        <strong className="inv-money" style={{ color: isNonBillable ? '#64748b' : '#0369a1' }}>
                          {isNonBillable ? 'Excluida (0,00 €)' : formatCurrencyES(st.pendingAmount)}
                        </strong>
                      </span>
                    </div>

                    {(st.advanceInvoiced > 0 || st.invoicedAmount > 0) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', fontSize: '0.77rem', color: 'var(--color-text-muted)', marginTop: '0.22rem' }}>
                        <span>
                          Anticipo facturado:{' '}
                          <strong className="inv-money" style={{ color: '#92400e' }}>
                            {formatCurrencyES(st.advanceInvoiced)}
                          </strong>
                        </span>
                        <span>
                          Total facturado:{' '}
                          <strong className="inv-money" style={{ color: '#166534' }}>
                            {formatCurrencyES(st.invoicedAmount)}
                          </strong>
                        </span>
                      </div>
                    )}

                    {st.fullyInvoicedByAdvances && (
                      <div style={{ fontSize: '0.74rem', color: '#166534', fontWeight: 600, marginTop: '0.25rem' }}>
                        Reserva totalmente facturada mediante anticipos (tratamiento documental final pendiente de validación fiscal).
                      </div>
                    )}
                  </div>

                  <div className="inv-card-actions" style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap', position: 'relative' }}>
                    {isDeferred || isNonBillable ? (
                      <button
                        type="button"
                        onClick={() => handleRecoverBooking(b)}
                        disabled={recoveringBookingId === b.id}
                        data-testid={`recover-btn-${b.id}`}
                        style={{
                          padding: '0.55rem 0.9rem',
                          borderRadius: 'var(--radius-sm)',
                          border: `1.5px solid ${houseColor}`,
                          backgroundColor: 'white',
                          color: houseColor,
                          fontWeight: 700,
                          fontSize: '0.82rem',
                          cursor: recoveringBookingId === b.id ? 'not-allowed' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.38rem'
                        }}
                      >
                        <RotateCcw size={14} /> {recoveringBookingId === b.id ? 'Recuperando...' : 'Recuperar para facturación'}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => setPaymentModalBookingId(b.id)}
                          data-testid={`payments-btn-${b.id}`}
                          style={{
                            padding: '0.55rem 0.85rem',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid var(--color-border)',
                            backgroundColor: 'white',
                            color: 'var(--color-text)',
                            fontWeight: 600,
                            fontSize: '0.82rem',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.38rem'
                          }}
                        >
                          <Wallet size={15} /> Registrar cobro
                        </button>
                        <button
                          type="button"
                          onClick={() => (b.existingDraft ? openModalForDraft(b.existingDraft) : openModalForBooking(b))}
                          data-testid={`prep-btn-${b.id}`}
                          style={{
                            padding: '0.58rem 0.95rem',
                            borderRadius: 'var(--radius-sm)',
                            border: b.existingDraft ? `1.5px solid ${houseColor}` : 'none',
                            backgroundColor: b.existingDraft ? 'white' : houseColor,
                            color: b.existingDraft ? houseColor : 'white',
                            fontWeight: 600,
                            fontSize: '0.83rem',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.4rem'
                          }}
                        >
                          {b.existingDraft ? (
                            <>
                              <Edit3 size={15} /> Continuar borrador
                            </>
                          ) : (
                            <>
                              <PlusCircle size={15} />
                              {st.billingStatus === 'partial' ? 'Preparar factura final' : 'Preparar factura'}
                            </>
                          )}
                        </button>
                        {!hasIssued && (
                          <div style={{ position: 'relative' }}>
                            <button
                              type="button"
                              aria-label="Más acciones sobre la reserva"
                              aria-expanded={isMenuOpen}
                              data-testid={`booking-menu-btn-${b.id}`}
                              onClick={() => setOpenMenuBookingId(isMenuOpen ? null : b.id)}
                              style={{
                                padding: '0.52rem 0.48rem',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid var(--color-border)',
                                backgroundColor: isMenuOpen ? '#f1f5f9' : 'white',
                                color: 'var(--color-text-muted)',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                              }}
                            >
                              <MoreVertical size={16} />
                            </button>
                            {isMenuOpen && (
                              <div
                                role="menu"
                                data-testid={`booking-menu-${b.id}`}
                                style={{
                                  position: 'absolute',
                                  right: 0,
                                  top: 'calc(100% + 4px)',
                                  minWidth: '215px',
                                  backgroundColor: 'white',
                                  border: '1px solid var(--color-border)',
                                  borderRadius: 'var(--radius-sm)',
                                  boxShadow: '0 8px 24px rgba(15, 31, 19, 0.14)',
                                  zIndex: 50,
                                  padding: '0.3rem',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: '0.15rem'
                                }}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid={`menu-defer-${b.id}`}
                                  onClick={() => {
                                    setOpenMenuBookingId(null);
                                    setClassificationModal({ isOpen: true, mode: 'deferred', booking: b });
                                  }}
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '0.48rem 0.65rem',
                                    border: 'none',
                                    borderRadius: '6px',
                                    backgroundColor: 'transparent',
                                    color: '#92400e',
                                    fontSize: '0.81rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.45rem'
                                  }}
                                >
                                  <Clock size={14} /> Pendiente de aclaración fiscal
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid={`menu-non-billable-${b.id}`}
                                  onClick={() => {
                                    setOpenMenuBookingId(null);
                                    setClassificationModal({ isOpen: true, mode: 'non_billable', booking: b });
                                  }}
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '0.48rem 0.65rem',
                                    border: 'none',
                                    borderRadius: '6px',
                                    backgroundColor: 'transparent',
                                    color: '#334155',
                                    fontSize: '0.81rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.45rem'
                                  }}
                                >
                                  <Ban size={14} /> Marcar como no facturable
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 2. BORRADORES (F1-MEJ-006) */}
      {activeTab === 'drafts' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
            {fiscalRuntime.isProductionFiscal
              ? 'Los borradores permanecen en esta pestaña aunque se completen sus datos hasta que los confirmes o elimines expresamente. No suman al total facturado ni al IVA.'
              : 'Los borradores permanecen en esta pestaña aunque se completen sus datos hasta que confirmes la simulación o los elimines expresamente. No suman al total facturado ni al IVA.'}
          </div>

          {draftsLoading ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal ? 'Cargando borradores...' : 'Cargando borradores guardados en STAGING...'}
            </div>
          ) : filteredDrafts.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal
                ? 'No hay borradores guardados para los filtros seleccionados.'
                : 'No hay borradores guardados en STAGING para los filtros seleccionados.'}
            </div>
          ) : (
            filteredDrafts.map((d) => {
              const completeness = evaluateDraftCompleteness(d);
              const houseColor = getHouseColor(d.houseId);
              const isConfirmingDelete = pendingDeleteDraftId === d.id;

              return (
                <div
                  key={d.id}
                  className="inv-card-row"
                  style={{
                    ...cardStyle,
                    borderLeft: `4px solid ${completeness.isComplete ? houseColor : '#d97706'}`
                  }}
                >
                  <div style={{ flex: 1, minWidth: '220px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <strong>{d.customer?.name || 'Sin receptor'}</strong>
                      <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px' }}>
                        Borrador · {KIND_BADGE[d.invoiceKind] || d.invoiceKind}
                      </span>
                      {completeness.isComplete ? (
                        <span
                          data-testid={`draft-status-complete-${d.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '999px' }}
                        >
                          Datos fiscales completos
                        </span>
                      ) : (
                        <span
                          data-testid={`draft-status-incomplete-${d.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px' }}
                        >
                          Faltan datos fiscales
                        </span>
                      )}
                      <span style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '999px' }}>
                        Continuar borrador
                      </span>
                    </div>

                    {!completeness.isComplete && (
                      <div style={{ fontSize: '0.76rem', color: '#991b1b', fontWeight: 600, marginTop: '0.22rem' }}>
                        Campos pendientes: {completeness.missingFields.join(', ')}
                      </div>
                    )}

                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.22rem' }}>
                      {getHouseName(d.houseId)} · Ref. {d.bookingReference} · Base:{' '}
                      <span className="inv-money">{formatCurrencyES(d.taxBase)}</span> · IVA:{' '}
                      <span className="inv-money">{d.taxTreatment === TAX_TREATMENTS.EXEMPT ? 'Exento' : formatCurrencyES(d.vatAmount)}</span> · Total:{' '}
                      <strong className="inv-money">{formatCurrencyES(d.totalAmount)}</strong>
                    </div>

                    <div style={{ fontSize: '0.73rem', color: 'var(--color-text-muted)', marginTop: '0.2rem' }}>
                      Creado: {formatDateTimeES(d.createdAt)} · Última modificación: {formatDateTimeES(d.updatedAt || d.createdAt)}
                    </div>
                  </div>

                  <div className="inv-card-actions" style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleConfirmDeleteDraft(d.id)}
                          disabled={deletingDraftId === d.id}
                          data-testid={`confirm-delete-draft-${d.id}`}
                          style={{
                            padding: '0.46rem 0.78rem',
                            borderRadius: 'var(--radius-sm)',
                            border: 'none',
                            backgroundColor: '#dc2626',
                            color: 'white',
                            fontWeight: 700,
                            fontSize: '0.78rem',
                            cursor: deletingDraftId === d.id ? 'not-allowed' : 'pointer',
                            opacity: deletingDraftId === d.id ? 0.65 : 1
                          }}
                        >
                          {deletingDraftId === d.id ? 'Eliminando...' : 'Confirmar eliminación'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteDraftId(null)}
                          style={{
                            padding: '0.46rem 0.72rem',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid var(--color-border)',
                            backgroundColor: 'white',
                            color: 'var(--color-text)',
                            fontWeight: 600,
                            fontSize: '0.78rem',
                            cursor: 'pointer'
                          }}
                        >
                          Cancelar
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => openModalForDraft(d)}
                          data-testid={`edit-draft-${d.id}`}
                          style={{
                            padding: '0.5rem 0.85rem',
                            borderRadius: 'var(--radius-sm)',
                            border: `1px solid ${houseColor}`,
                            backgroundColor: 'white',
                            color: houseColor,
                            fontWeight: 600,
                            fontSize: '0.82rem',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem'
                          }}
                        >
                          <Edit3 size={14} /> Revisar / Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteDraftId(d.id)}
                          data-testid={`delete-draft-${d.id}`}
                          style={{
                            padding: '0.5rem 0.68rem',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid #fecaca',
                            backgroundColor: '#fef2f2',
                            color: '#dc2626',
                            cursor: 'pointer'
                          }}
                          title="Eliminar borrador"
                          aria-label="Eliminar borrador"
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 3. HISTORIAL DE FACTURAS EMITIDAS (F4.1) */}
      {activeTab === 'issued' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {/* Filtros específicos y ordenación */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.65rem', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Ejercicio
                </label>
                <select value={issuedYear} onChange={(e) => setIssuedYear(e.target.value)} style={filterInputStyle} data-testid="issued-year-filter">
                  <option value="all">Todos</option>
                  {availableIssuedYears.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Trimestre (emisión)
                </label>
                <select value={issuedQuarter} onChange={(e) => setIssuedQuarter(e.target.value)} style={filterInputStyle} data-testid="issued-quarter-filter">
                  <option value="all">Todo el año</option>
                  <option value="Q1">1T (Ene - Mar)</option>
                  <option value="Q2">2T (Abr - Jun)</option>
                  <option value="Q3">3T (Jul - Sep)</option>
                  <option value="Q4">4T (Oct - Dic)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Tipo de factura
                </label>
                <select value={issuedKind} onChange={(e) => setIssuedKind(e.target.value)} style={filterInputStyle} data-testid="issued-kind-filter">
                  <option value="all">Todos los tipos</option>
                  <option value={INVOICE_KINDS.FULL}>Íntegra</option>
                  <option value={INVOICE_KINDS.ADVANCE}>Anticipo</option>
                  <option value={INVOICE_KINDS.FINAL}>Final</option>
                  <option value={INVOICE_KINDS.RECTIFYING}>Rectificativa</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Ordenar por
                </label>
                <select value={issuedSort} onChange={(e) => setIssuedSort(e.target.value)} style={filterInputStyle} data-testid="issued-sort-select">
                  <option value="issueDate_desc">Fecha emisión (más recientes)</option>
                  <option value="issueDate_asc">Fecha emisión (más antiguas)</option>
                  <option value="number_desc">Número de factura (desc.)</option>
                  <option value="number_asc">Número de factura (asc.)</option>
                  <option value="customer_asc">Cliente (A - Z)</option>
                  <option value="customer_desc">Cliente (Z - A)</option>
                  <option value="amount_desc">Importe (mayor a menor)</option>
                  <option value="amount_asc">Importe (menor a mayor)</option>
                </select>
              </div>
            </div>

            {/* Totales del listado filtrado */}
            <div
              data-testid="issued-filtered-totals"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                gap: '0.55rem',
                backgroundColor: '#f8fafc',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-sm)',
                padding: '0.6rem 0.8rem'
              }}
            >
              <div>
                <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
                  Facturas filtradas
                </div>
                <div data-testid="issued-total-count" style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                  {filteredIssued.length}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
                  Base imponible
                </div>
                <div data-testid="issued-total-base" className="inv-money" style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  {formatCurrencyES(kpiTotals.taxBase)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
                  IVA repercutido
                </div>
                <div data-testid="issued-total-vat" className="inv-money" style={{ fontSize: '1.05rem', fontWeight: 800, color: '#b45309' }}>
                  {formatCurrencyES(kpiTotals.vatAmount)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
                  Importe total
                </div>
                <div data-testid="issued-total-gross" className="inv-money" style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                  {formatCurrencyES(kpiTotals.totalAmount)}
                </div>
              </div>
            </div>

            {/* Barra de selección múltiple y exportación (ZIP + CSV) */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text)', cursor: filteredIssued.length ? 'pointer' : 'default' }}>
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  disabled={filteredIssued.length === 0}
                  data-testid="select-all-issued-checkbox"
                  style={{ width: '16px', height: '16px', accentColor: 'var(--color-primary)', cursor: 'pointer' }}
                />
                <span>
                  Seleccionar todas las filtradas ({selectedVisibleIds.length}/{filteredIssued.length})
                </span>
              </label>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={handleDownloadSelectedZip}
                  disabled={selectedVisibleIds.length === 0 || isDownloadingZip}
                  data-testid="download-selected-zip-btn"
                  style={{
                    padding: '0.48rem 0.85rem',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    backgroundColor: selectedVisibleIds.length > 0 ? 'var(--color-primary)' : '#cbd5e1',
                    color: 'white',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: selectedVisibleIds.length === 0 || isDownloadingZip ? 'not-allowed' : 'pointer',
                    opacity: isDownloadingZip ? 0.7 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.38rem'
                  }}
                >
                  <FileArchive size={15} />
                  {isDownloadingZip
                    ? 'Generando ZIP...'
                    : `Descargar ZIP (${selectedVisibleIds.length})`}
                </button>

                <button
                  type="button"
                  onClick={handleExportFilteredCsv}
                  disabled={filteredIssued.length === 0}
                  data-testid="export-filtered-csv-btn"
                  style={{
                    padding: '0.48rem 0.85rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-primary)',
                    backgroundColor: 'white',
                    color: 'var(--color-primary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: filteredIssued.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: filteredIssued.length === 0 ? 0.55 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.38rem'
                  }}
                >
                  <FileSpreadsheet size={15} /> Exportar CSV (Excel)
                </button>
              </div>
            </div>
          </div>

          {issuedLoading ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal ? 'Cargando facturas emitidas...' : 'Cargando facturas de prueba desde STAGING...'}
            </div>
          ) : filteredIssued.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              {fiscalRuntime.isProductionFiscal
                ? 'No hay facturas emitidas para los filtros seleccionados.'
                : 'No hay documentos simulados emitidos para los filtros seleccionados.'}
            </div>
          ) : (
            filteredIssued.map((inv) => {
              const houseColor = getHouseColor(inv.houseId);
              const isSelected = selectedIssuedIds.includes(inv.id);
              const isRect = inv.invoiceKind === INVOICE_KINDS.RECTIFYING;
              const rectSummary = !isRect ? computeRectifiableSummary(inv) : null;
              return (
                <div
                  key={inv.id}
                  className="inv-card-row"
                  style={{
                    ...cardStyle,
                    borderLeft: `4px solid ${isRect ? '#b91c1c' : houseColor}`,
                    backgroundColor: isSelected ? '#f8fafc' : 'white'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem', flex: 1, minWidth: '220px' }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelectIssued(inv.id)}
                      aria-label={`Seleccionar factura ${inv.simNumber}`}
                      data-testid={`select-issued-${inv.simNumber}`}
                      style={{ width: '17px', height: '17px', marginTop: '0.2rem', accentColor: houseColor, cursor: 'pointer', flexShrink: 0 }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, color: isRect ? '#991b1b' : houseColor }}>
                          {inv.simNumber}
                        </span>
                        <strong>{inv.customer?.name}</strong>
                        {inv.customer?.taxId && (
                          <span style={{ fontSize: '0.73rem', fontFamily: 'monospace', color: 'var(--color-text-muted)' }}>
                            ({inv.customer.taxId})
                          </span>
                        )}
                        <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: HOUSE_COLORS[inv.houseId]?.soft || '#f8fafc', color: houseColor, padding: '2px 8px', borderRadius: '999px', border: `1px solid ${houseColor}33` }}>
                          {getHouseName(inv.houseId)}
                        </span>
                        <span
                          style={{
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            backgroundColor: isRect ? '#fee2e2' : '#dcfce7',
                            color: isRect ? '#991b1b' : '#166534',
                            padding: '2px 8px',
                            borderRadius: '999px'
                          }}
                        >
                          Prueba (sin validez fiscal) · {KIND_BADGE[inv.invoiceKind] || inv.invoiceKind}
                        </span>
                        {isRect && inv.rectifiedDocumentNumber && (
                          <span
                            data-testid={`rectifies-badge-${inv.simNumber}`}
                            style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fffbeb', color: '#92400e', padding: '2px 8px', borderRadius: '999px', border: '1px solid #fcd34d' }}
                          >
                            Rectifica a {inv.rectifiedDocumentNumber} ({formatDateES(inv.rectifiedDocumentDate)})
                          </span>
                        )}
                        {!isRect && rectSummary && rectSummary.count > 0 && (
                          <span
                            data-testid={`rectified-summary-${inv.simNumber}`}
                            style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef2f2', color: '#991b1b', padding: '2px 8px', borderRadius: '999px', border: '1px solid #fca5a5' }}
                          >
                            Rectificada ({rectSummary.count}) · Neto: {formatCurrencyES(rectSummary.total)}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.22rem' }}>
                        Emisión: <strong>{formatDateES(inv.issueDate)}</strong> · Operación: {formatDateES(inv.operationDate)} · {getChannelName(inv.channelId)} · Ref. {inv.bookingReference}
                      </div>
                      {isRect && inv.rectificationReason && (
                        <div style={{ fontSize: '0.76rem', color: '#7f1d1d', marginTop: '0.18rem' }}>
                          Motivo: {inv.rectificationReason}
                        </div>
                      )}
                      <div style={{ fontSize: '0.81rem', marginTop: '0.22rem', display: 'flex', flexWrap: 'wrap', gap: '0.7rem' }}>
                        <span>Base: <strong className="inv-money" style={{ color: Number(inv.taxBase) < 0 ? '#991b1b' : undefined }}>{formatCurrencyES(inv.taxBase)}</strong></span>
                        <span>
                          IVA: <strong className="inv-money" style={{ color: Number(inv.vatAmount) < 0 ? '#991b1b' : undefined }}>{inv.taxTreatment === TAX_TREATMENTS.EXEMPT ? 'Exento' : `${inv.vatRate} % (${formatCurrencyES(inv.vatAmount)})`}</strong>
                        </span>
                        <span>Total: <strong className="inv-money" style={{ color: Number(inv.totalAmount) < 0 ? '#991b1b' : houseColor }}>{formatCurrencyES(inv.totalAmount)}</strong></span>
                      </div>
                    </div>
                  </div>
                  <div className="inv-card-actions" style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {inv.pdfAvailable ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleOpenInvoicePdf(inv, { download: false })}
                          disabled={pdfActionDocId === inv.id}
                          data-testid={`open-pdf-${inv.simNumber}`}
                          style={{
                            padding: '0.5rem 0.85rem',
                            borderRadius: 'var(--radius-sm)',
                            border: 'none',
                            backgroundColor: houseColor,
                            color: 'white',
                            fontWeight: 600,
                            fontSize: '0.81rem',
                            cursor: pdfActionDocId === inv.id ? 'not-allowed' : 'pointer',
                            opacity: pdfActionDocId === inv.id ? 0.65 : 1,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem'
                          }}
                        >
                          <FileText size={14} /> Ver PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenInvoicePdf(inv, { download: true })}
                          disabled={pdfActionDocId === inv.id}
                          data-testid={`download-pdf-${inv.simNumber}`}
                          style={{
                            padding: '0.5rem 0.85rem',
                            borderRadius: 'var(--radius-sm)',
                            border: `1px solid ${houseColor}`,
                            backgroundColor: 'white',
                            color: houseColor,
                            fontWeight: 600,
                            fontSize: '0.81rem',
                            cursor: pdfActionDocId === inv.id ? 'not-allowed' : 'pointer',
                            opacity: pdfActionDocId === inv.id ? 0.65 : 1,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem'
                          }}
                        >
                          <Download size={14} /> Descargar PDF
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleRetryInvoicePdf(inv)}
                        disabled={pdfActionDocId === inv.id}
                        data-testid={`retry-pdf-${inv.simNumber}`}
                        style={{
                          padding: '0.5rem 0.85rem',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid #d97706',
                          backgroundColor: '#fffbeb',
                          color: '#92400e',
                          fontWeight: 700,
                          fontSize: '0.81rem',
                          cursor: pdfActionDocId === inv.id ? 'not-allowed' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem'
                        }}
                      >
                        <RefreshCw size={14} /> {pdfActionDocId === inv.id ? 'Generando PDF...' : 'Reintentar PDF'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openReadOnlyPreview(inv)}
                      data-testid={`view-issued-${inv.simNumber}`}
                      style={{
                        padding: '0.5rem 0.85rem',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'white',
                        color: 'var(--color-text)',
                        fontWeight: 600,
                        fontSize: '0.81rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <Eye size={14} /> Vista previa
                    </button>
                    {!isRect && (
                      <button
                        type="button"
                        onClick={() => openModalForRectification(inv)}
                        data-testid={`rectify-issued-${inv.simNumber}`}
                        style={{
                          padding: '0.5rem 0.85rem',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid #fca5a5',
                          backgroundColor: '#fef2f2',
                          color: '#991b1b',
                          fontWeight: 700,
                          fontSize: '0.81rem',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem'
                        }}
                      >
                        <RotateCcw size={14} /> Rectificar factura
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 4. RESUMEN FISCAL Y TRIMESTRAL (F4.4) */}
      {activeTab === 'summary' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }} data-testid="fiscal-summary-panel">
          {/* Filtros y criterio temporal */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.65rem', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Ejercicio
                </label>
                <select value={summaryYear} onChange={(e) => setSummaryYear(e.target.value)} style={filterInputStyle} data-testid="summary-year">
                  {availableIssuedYears.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                  <option value="all">Todos</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Trimestre
                </label>
                <select value={summaryQuarter} onChange={(e) => setSummaryQuarter(e.target.value)} style={filterInputStyle} data-testid="summary-quarter">
                  <option value="all">Año completo</option>
                  <option value="Q1">1T (Ene - Mar)</option>
                  <option value="Q2">2T (Abr - Jun)</option>
                  <option value="Q3">3T (Jul - Sep)</option>
                  <option value="Q4">4T (Oct - Dic)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Alojamiento
                </label>
                <select value={summaryHouse} onChange={(e) => setSummaryHouse(e.target.value)} style={filterInputStyle} data-testid="summary-house">
                  <option value="all">Todos los alojamientos</option>
                  {HOUSES.map((h) => (
                    <option key={h.id} value={h.id}>{getHouseName(h.id)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Canal de reserva
                </label>
                <select value={summaryChannel} onChange={(e) => setSummaryChannel(e.target.value)} style={filterInputStyle} data-testid="summary-channel">
                  <option value="all">Todos los canales</option>
                  {CHANNELS.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Criterio temporal
                </label>
                <select value={summaryDateBasis} onChange={(e) => setSummaryDateBasis(e.target.value)} style={filterInputStyle} data-testid="summary-date-basis">
                  <option value="issueDate">Fecha de expedición</option>
                  <option value="operationDate">Fecha de operación</option>
                  <option value="accrualDate">Fecha de devengo</option>
                </select>
              </div>
            </div>

            <div
              data-testid="summary-criterion-banner"
              style={{
                backgroundColor: '#fffbeb',
                border: '1px solid #fcd34d',
                borderRadius: 'var(--radius-sm)',
                padding: '0.55rem 0.8rem',
                fontSize: '0.77rem',
                color: '#92400e',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem'
              }}
            >
              <span>
                Criterio temporal activo: <strong>{summaryDateBasis === 'accrualDate' ? 'Fecha de devengo' : summaryDateBasis === 'operationDate' ? 'Fecha de operación' : 'Fecha de expedición'}</strong> · Excluye borradores, cobros sin facturar y comisiones de plataformas.{' '}
            {fiscalRuntime.isProductionFiscal
              ? 'Resumen calculado sobre facturas confirmadas.'
              : 'Documentación de prueba sin validez fiscal (entorno STAGING).'}
              </span>
            </div>

            {/* Acciones de documentación para la gestoría */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Documentación para la gestoría (periodo seleccionado)
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                <button
                  type="button"
                  onClick={handleExportSummaryInvoicesCsv}
                  disabled={fiscalSummary.documentsCount === 0}
                  data-testid="summary-export-invoices-csv-btn"
                  style={{
                    padding: '0.46rem 0.8rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-primary)',
                    backgroundColor: 'white',
                    color: 'var(--color-primary)',
                    fontWeight: 700,
                    fontSize: '0.79rem',
                    cursor: fiscalSummary.documentsCount === 0 ? 'not-allowed' : 'pointer',
                    opacity: fiscalSummary.documentsCount === 0 ? 0.55 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <FileSpreadsheet size={14} /> CSV Facturas
                </button>
                <button
                  type="button"
                  onClick={handleExportSummaryBreakdownCsv}
                  data-testid="summary-export-breakdown-csv-btn"
                  style={{
                    padding: '0.46rem 0.8rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-primary)',
                    backgroundColor: 'white',
                    color: 'var(--color-primary)',
                    fontWeight: 700,
                    fontSize: '0.79rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <FileSpreadsheet size={14} /> CSV Resumen fiscal
                </button>
                <button
                  type="button"
                  onClick={handleExportVatRegisterCsv}
                  disabled={fiscalSummary.documentsCount === 0}
                  data-testid="summary-export-vat-register-csv-btn"
                  style={{
                    padding: '0.46rem 0.8rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-primary)',
                    backgroundColor: 'white',
                    color: 'var(--color-primary)',
                    fontWeight: 700,
                    fontSize: '0.79rem',
                    cursor: fiscalSummary.documentsCount === 0 ? 'not-allowed' : 'pointer',
                    opacity: fiscalSummary.documentsCount === 0 ? 0.55 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <FileSpreadsheet size={14} /> CSV Libro Registro IVA
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSummaryZip}
                  disabled={isDownloadingSummaryZip || fiscalSummary.documentsCount === 0}
                  data-testid="summary-download-zip-btn"
                  style={{
                    padding: '0.46rem 0.85rem',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    backgroundColor: fiscalSummary.documentsCount > 0 ? 'var(--color-primary)' : '#cbd5e1',
                    color: 'white',
                    fontWeight: 700,
                    fontSize: '0.79rem',
                    cursor: isDownloadingSummaryZip || fiscalSummary.documentsCount === 0 ? 'not-allowed' : 'pointer',
                    opacity: isDownloadingSummaryZip ? 0.7 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem'
                  }}
                >
                  <FileArchive size={14} />
                  {isDownloadingSummaryZip ? 'Preparando ZIP...' : `ZIP Gestoría (${fiscalSummary.documentsCount} PDFs + 2 CSVs)`}
                </button>
              </div>
            </div>
          </div>

          {/* 7 Indicadores económicos del periodo */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.65rem' }}>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Facturas emitidas</div>
              <div data-testid="summary-count" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.18rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <Receipt size={16} /> {fiscalSummary.documentsCount}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Base gravada</div>
              <div data-testid="summary-taxable-base" className="inv-money" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--color-text)', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.taxableBase)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Base exenta</div>
              <div data-testid="summary-exempt" className="inv-money" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--color-secondary)', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.exemptAmount)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>IVA repercutido</div>
              <div data-testid="summary-vat" className="inv-money" style={{ fontSize: '1.22rem', fontWeight: 800, color: '#b45309', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.vatAmount)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Facturas positivas</div>
              <div data-testid="summary-positive" className="inv-money" style={{ fontSize: '1.22rem', fontWeight: 800, color: '#166534', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.positiveTotal)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Rectificaciones</div>
              <div data-testid="summary-rectifications" className="inv-money" style={{ fontSize: '1.22rem', fontWeight: 800, color: fiscalSummary.rectificationsTotal < 0 ? '#991b1b' : 'var(--color-text)', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.rectificationsTotal)}
              </div>
            </div>
            <div style={{ ...cardStyle, borderLeft: '4px solid var(--color-primary)' }}>
              <div style={{ fontSize: '0.69rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Total neto facturado</div>
              <div data-testid="summary-total" className="inv-money" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.18rem' }}>
                {formatCurrencyES(fiscalSummary.totalAmount)}
              </div>
            </div>
          </div>

          {/* Desgloses: Alojamiento, Tipo de IVA, Naturaleza, Canal y Mes */}
          <div className="inv-breakdown-grid">
            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.65rem 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por alojamiento
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.4rem' }}>Alojamiento</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Docs.</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {['gredos', 'valles'].map((hKey) => {
                      const row = fiscalSummary.byHouse[hKey];
                      const hColor = getHouseColor(hKey);
                      return (
                        <tr key={hKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.5rem 0.4rem', fontWeight: 700, color: hColor }}>{getHouseName(hKey)}</td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}>{row.documentsCount}</td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.taxableBase + row.exemptAmount)}</span></td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.vatAmount)}</span></td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem', fontWeight: 700 }}><span className="inv-money">{formatCurrencyES(row.totalAmount)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.65rem 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por tipo de IVA
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.4rem' }}>Tratamiento</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {['rate10', 'rate21', 'rate0', 'exempt', 'notSubject'].map((tKey) => {
                      const row = fiscalSummary.byTaxTreatment[tKey];
                      if (!row) return null;
                      return (
                        <tr key={tKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.5rem 0.4rem', fontWeight: 600 }}>{row.label} ({row.documentsCount})</td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.baseAmount)}</span></td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}>
                            <span className="inv-money">
                              {tKey === 'exempt' ? 'Exenta' : tKey === 'notSubject' ? 'No sujeta' : formatCurrencyES(row.vatAmount)}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem', fontWeight: 700 }}><span className="inv-money">{formatCurrencyES(row.totalAmount)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.65rem 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por naturaleza
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.4rem' }}>Tipo</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Docs.</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {['full', 'advance', 'final', 'rectifying'].map((kKey) => {
                      const row = fiscalSummary.byKind[kKey];
                      return (
                        <tr key={kKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.5rem 0.4rem', fontWeight: 600, color: kKey === 'rectifying' ? '#991b1b' : undefined }}>{row.label}</td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}>{row.documentsCount}</td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.baseAmount)}</span></td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.vatAmount)}</span></td>
                          <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem', fontWeight: 700 }}><span className="inv-money">{formatCurrencyES(row.totalAmount)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.65rem 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por canal de reserva
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.4rem' }}>Canal</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Docs.</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(fiscalSummary.byChannel || {}).map(([cKey, row]) => (
                      <tr key={cKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                        <td style={{ padding: '0.5rem 0.4rem', fontWeight: 600 }}>{getChannelName(cKey)}</td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}>{row.documentsCount}</td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.baseAmount)}</span></td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(row.vatAmount)}</span></td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem', fontWeight: 700 }}><span className="inv-money">{formatCurrencyES(row.totalAmount)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Desglose mensual */}
          <div style={cardStyle}>
            <h3 style={{ margin: '0 0 0.65rem 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-primary)' }}>
              Desglose por mes ({summaryDateBasis === 'operationDate' ? 'según fecha de operación' : 'según fecha de emisión'})
            </h3>
            {fiscalSummary.byMonth.length === 0 ? (
              <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', textAlign: 'center', padding: '1rem' }}>
                No hay facturas emitidas en el periodo y filtros seleccionados.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.4rem' }}>Mes</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Docs.</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.4rem' }}>Total neto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fiscalSummary.byMonth.map((m) => (
                      <tr key={m.monthKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                        <td style={{ padding: '0.5rem 0.4rem', fontWeight: 700, fontFamily: 'monospace' }}>{m.monthKey}</td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}>{m.documentsCount}</td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(m.baseAmount)}</span></td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem' }}><span className="inv-money">{formatCurrencyES(m.vatAmount)}</span></td>
                        <td style={{ textAlign: 'right', padding: '0.5rem 0.4rem', fontWeight: 700 }}><span className="inv-money">{formatCurrencyES(m.totalAmount)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {modalState.isOpen && (
        <InvoicePrepModal
          key={
            modalState.draft?.id ||
            (modalState.rectifyingInvoice ? `rect-${modalState.rectifyingInvoice.id}` : null) ||
            (modalState.booking ? `bk-${modalState.booking.id}` : 'modal')
          }
          isOpen={modalState.isOpen}
          booking={modalState.booking}
          initialDraft={modalState.draft}
          rectifyingInvoice={modalState.rectifyingInvoice}
          rectifiableSummary={modalState.rectifiableSummary}
          readOnlyPreview={modalState.readOnlyPreview}
          invoicedAdvanceFromHistory={modalAdvanceFromHistory}
          fiscalConfig={fiscalConfig}
          runtime={fiscalRuntime}
          onClose={closeModal}
          onSaveCustomer={handleSaveCustomer}
          onSaveDraft={handleSaveDraft}
          onConfirmSimulation={handleConfirmSimulation}
        />
      )}

      {paymentModalBookingId && (
        <PaymentRecordModal
          isOpen={Boolean(paymentModalBookingId)}
          booking={bookingsWithState.find((b) => b.id === paymentModalBookingId) || null}
          houseName={getHouseName(
            bookingsWithState.find((b) => b.id === paymentModalBookingId)?.houseId
          )}
          onClose={() => setPaymentModalBookingId(null)}
          onPaymentsChanged={loadBookings}
        />
      )}

      {classificationModal.isOpen && classificationModal.booking && (
        <BookingClassificationModal
          isOpen={classificationModal.isOpen}
          mode={classificationModal.mode}
          booking={classificationModal.booking}
          houseName={getHouseName(classificationModal.booking.houseId)}
          onClose={() => setClassificationModal({ isOpen: false, mode: 'deferred', booking: null })}
          onSaved={async (savedMode) => {
            await loadBookings();
            showTemporaryFeedback(
              savedMode === 'non_billable'
                ? `Reserva ${classificationModal.booking.reference} clasificada como no facturable.`
                : `Reserva ${classificationModal.booking.reference} registrada como pendiente de aclaración fiscal.`
            );
          }}
        />
      )}

      {isConfigOpen && (
        <FiscalConfigModal
          isOpen={isConfigOpen}
          config={fiscalConfig}
          runtime={fiscalRuntime}
          onSave={async (nextCfg) => {
            const saved = await saveFiscalConfig(nextCfg);
            setFiscalConfig((prev) => ({
              ...prev,
              ...saved,
              defaults: {
                ...prev.defaults,
                ...(nextCfg.defaults || {}),
                ...(saved.defaults || {})
              }
            }));
            setConfigError('');
            await loadBookings();
            showTemporaryFeedback(
              fiscalRuntime.isProductionFiscal
                ? 'Configuración fiscal guardada correctamente en PRODUCCIÓN.'
                : 'Configuración fiscal guardada correctamente en STAGING.',
              4000
            );
          }}
          onClose={() => setIsConfigOpen(false)}
        />
      )}
    </div>
  );
};

export default Invoicing;
