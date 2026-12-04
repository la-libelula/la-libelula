import React, { useState, useMemo, useRef } from 'react';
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
  ArrowUpDown
} from 'lucide-react';
import { HOUSES, CHANNELS } from '../utils/constants';
import {
  MOCK_FISCAL_CONFIG_DEFAULT,
  MOCK_PENDING_BOOKINGS,
  MOCK_INITIAL_DRAFTS,
  MOCK_INITIAL_ISSUED
} from '../data/invoicingMockData';
import {
  formatCurrencyES,
  formatDateES,
  formatDateTimeES,
  computeFiscalSummary,
  getBookingInvoicingState,
  evaluateDraftCompleteness,
  eurosToCents,
  centsToEuros,
  TAX_TREATMENTS,
  INVOICE_KINDS
} from '../utils/invoicingCalculator';
import InvoicePrepModal from '../components/invoicing/InvoicePrepModal';
import FiscalConfigModal from '../components/invoicing/FiscalConfigModal';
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

  // Filtros de periodo en Emitidas simuladas (F1-MEJ-004)
  const [issuedYear, setIssuedYear] = useState('all');
  const [issuedQuarter, setIssuedQuarter] = useState('all');

  // Filtros específicos de Resumen Fiscal (F1-MEJ-007)
  const [summaryYear, setSummaryYear] = useState('2026');
  const [summaryQuarter, setSummaryQuarter] = useState('all');
  const [summaryHouse, setSummaryHouse] = useState('all');

  // Estado 100 % en memoria (sin escritura en Supabase)
  const [fiscalConfig, setFiscalConfig] = useState(MOCK_FISCAL_CONFIG_DEFAULT);
  const [allBookings] = useState(MOCK_PENDING_BOOKINGS);
  const [drafts, setDrafts] = useState(MOCK_INITIAL_DRAFTS);
  const [issuedInvoices, setIssuedInvoices] = useState(MOCK_INITIAL_ISSUED);
  const [simCounter, setSimCounter] = useState(4);
  const [pendingDeleteDraftId, setPendingDeleteDraftId] = useState(null);
  const confirmLockRef = useRef(false);
  const feedbackTimerRef = useRef(null);

  // Modales
  const [modalState, setModalState] = useState({
    isOpen: false,
    booking: null,
    draft: null,
    readOnlyPreview: false
  });
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [simFeedback, setSimFeedback] = useState('');

  const getHouseName = (id) =>
    fiscalConfig?.accommodations?.[id]?.commercialName ||
    HOUSES.find((h) => h.id === id)?.name ||
    id;
  const getChannelName = (id) => CHANNELS.find((c) => c.id === id)?.name || id;
  const getHouseColor = (id) => HOUSE_COLORS[id]?.primary || 'var(--color-primary)';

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
      return {
        ...b,
        invoicingState,
        existingDraft,
        hasDraft: Boolean(existingDraft)
      };
    });
  }, [allBookings, issuedInvoices, drafts]);

  // Reservas pendientes o parcialmente facturadas (excluye completamente facturadas)
  const activePendingBookings = useMemo(
    () => bookingsWithState.filter((b) => b.invoicingState.billingStatus !== 'invoiced'),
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

  const filteredPending = useMemo(() => {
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

  const totalPendingAmount = useMemo(() => {
    let cents = 0;
    for (const b of filteredPending) {
      const c = eurosToCents(b.invoicingState.pendingAmount);
      if (!Number.isNaN(c)) cents += c;
    }
    return centsToEuros(cents);
  }, [filteredPending]);

  const filteredDrafts = useMemo(
    () =>
      drafts
        .filter((d) => matchesCommonFilters(d, 'issueDate'))
        .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')),
    [drafts, houseFilter, channelFilter, dateFrom, dateTo, searchQuery]
  );

  // Histórico ordenado de más reciente a más antigua por defecto + filtros de ejercicio y trimestre (F1-MEJ-004)
  const filteredIssued = useMemo(() => {
    return issuedInvoices
      .filter((inv) => {
        if (!matchesCommonFilters(inv, 'issueDate')) return false;
        const dateStr = inv.issueDate || inv.operationDate || '';
        const y = dateStr.slice(0, 4);
        const m = Number(dateStr.slice(5, 7));
        if (issuedYear !== 'all' && y !== String(issuedYear)) return false;
        if (issuedQuarter !== 'all' && `Q${Math.ceil(m / 3)}` !== issuedQuarter) return false;
        return true;
      })
      .sort((a, b) => {
        const cmpDate = (b.issueDate || '').localeCompare(a.issueDate || '');
        if (cmpDate !== 0) return cmpDate;
        return (b.simNumber || '').localeCompare(a.simNumber || '');
      });
  }, [issuedInvoices, houseFilter, channelFilter, dateFrom, dateTo, searchQuery, issuedYear, issuedQuarter]);

  const kpiTotals = useMemo(
    () => computeFiscalSummary(filteredIssued, { houseId: 'all', year: 'all', quarter: 'all' }),
    [filteredIssued]
  );

  const effectiveSummaryHouse = summaryHouse !== 'all' ? summaryHouse : houseFilter;
  const fiscalSummary = useMemo(
    () =>
      computeFiscalSummary(issuedInvoices, {
        houseId: effectiveSummaryHouse,
        year: summaryYear,
        quarter: summaryQuarter
      }),
    [issuedInvoices, effectiveSummaryHouse, summaryYear, summaryQuarter]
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

  const openModalForBooking = (booking) => {
    setModalState({ isOpen: true, booking, draft: null, readOnlyPreview: false });
  };

  const openModalForDraft = (draft) => {
    const originBooking = bookingsWithState.find((b) => b.id === draft.bookingId) || null;
    setModalState({ isOpen: true, booking: originBooking, draft, readOnlyPreview: false });
  };

  const openReadOnlyPreview = (invoice) => {
    const originBooking = bookingsWithState.find((b) => b.id === invoice.bookingId) || null;
    setModalState({ isOpen: true, booking: originBooking, draft: invoice, readOnlyPreview: true });
  };

  const closeModal = () => {
    setModalState({ isOpen: false, booking: null, draft: null, readOnlyPreview: false });
  };

  // F1-MEJ-006 & F1.8.1: Guardar o editar borrador conserva el estado de borrador sin duplicar
  const handleSaveDraft = (payload) => {
    setDrafts((prev) => {
      const byId = prev.find((d) => d.id === payload.id);
      if (byId) {
        return prev.map((d) =>
          d.id === payload.id
            ? { ...payload, createdAt: d.createdAt || payload.createdAt, status: 'draft' }
            : d
        );
      }
      const byBookingAndKind = payload.bookingId
        ? prev.find((d) => d.bookingId === payload.bookingId && d.invoiceKind === payload.invoiceKind)
        : null;
      if (byBookingAndKind) {
        return prev.map((d) =>
          d.id === byBookingAndKind.id
            ? { ...payload, id: byBookingAndKind.id, createdAt: d.createdAt || payload.createdAt, status: 'draft' }
            : d
        );
      }
      return [{ ...payload, status: 'draft' }, ...prev];
    });
    closeModal();
    setActiveTab('drafts');
    const completeness = evaluateDraftCompleteness(payload);
    showTemporaryFeedback(
      completeness.isComplete
        ? 'Borrador guardado en memoria con datos completos (pendiente de confirmar simulación).'
        : `Borrador guardado en memoria (datos incompletos: faltan ${completeness.missingFields.join(', ')}).`,
      4000
    );
  };

  const handleConfirmSimulation = (payload) => {
    if (confirmLockRef.current) return;
    confirmLockRef.current = true;

    const seriesPrefix =
      fiscalConfig?.defaults?.seriesMode === 'shared'
        ? fiscalConfig?.defaults?.seriesShared || 'SIM-2026'
        : fiscalConfig?.accommodations?.[payload.houseId]?.seriesPrefix ||
          (payload.houseId === 'valles' ? 'SIM-V2026' : 'SIM-G2026');
    const nextSeq = String(simCounter).padStart(4, '0');
    const simInvoice = {
      ...payload,
      id: `issued-sim-${Date.now()}-${nextSeq}`,
      simNumber: `${seriesPrefix}-${nextSeq}`,
      status: 'simulated_issued'
    };

    const matchedBooking = payload.bookingId
      ? bookingsWithState.find((b) => b.id === payload.bookingId)
      : null;
    const prevInvoiced = Number(matchedBooking?.invoicingState?.invoicedAmount || 0);
    const totalAfterSim = Number((prevInvoiced + Number(payload.totalAmount || 0)).toFixed(2));
    const isFullyInvoiced =
      payload.invoiceKind === INVOICE_KINDS.FULL ||
      payload.invoiceKind === INVOICE_KINDS.FINAL ||
      (matchedBooking && totalAfterSim >= Number(matchedBooking.totalAmount || 0) - 0.009);

    setSimCounter((c) => c + 1);
    setIssuedInvoices((prev) => [simInvoice, ...prev]);

    if (matchedBooking && isFullyInvoiced) {
      setDrafts((prev) =>
        prev.filter((d) => d.id !== payload.id && d.bookingId !== matchedBooking.id)
      );
    } else {
      setDrafts((prev) => prev.filter((d) => d.id !== payload.id));
    }

    closeModal();
    setActiveTab('issued');
    showTemporaryFeedback(
      `Simulación confirmada correctamente (${simInvoice.simNumber}) — documento añadido al histórico simulado sin validez fiscal.`,
      5000
    );

    setTimeout(() => {
      confirmLockRef.current = false;
    }, 300);
  };

  const handleConfirmDeleteDraft = (draftId) => {
    setDrafts((prev) => prev.filter((d) => d.id !== draftId));
    setPendingDeleteDraftId(null);
    showTemporaryFeedback('Borrador eliminado de la memoria de simulación.', 3500);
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

      {/* Aviso obligatorio permanente */}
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
        <span>MODO SIMULACIÓN — Datos ficticios. No se emiten facturas fiscales reales.</span>
      </div>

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
            {filteredPending.length}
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
          { id: 'pending', label: `Pendientes (${filteredPending.length})`, icon: Clock },
          { id: 'drafts', label: `Borradores (${filteredDrafts.length})`, icon: Edit3 },
          { id: 'issued', label: `Emitidas simuladas (${filteredIssued.length})`, icon: CheckCircle2 },
          { id: 'summary', label: 'Resumen fiscal', icon: BarChart3 }
        ].map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
              Importes calculados sobre reservas pendientes y parciales (sin duplicar borradores).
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

          {filteredPending.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              No hay reservas pendientes de facturar para los filtros seleccionados.
            </div>
          ) : (
            filteredPending.map((b) => {
              const st = b.invoicingState;
              const houseColor = getHouseColor(b.houseId);
              return (
                <div
                  key={b.id}
                  className="inv-card-row"
                  style={{
                    ...cardStyle,
                    borderLeft: `4px solid ${houseColor}`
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
                      {st.billingStatus === 'partial' && (
                        <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '999px' }}>
                          Facturada parcialmente
                        </span>
                      )}
                      {b.hasDraft && (
                        <span style={{ fontSize: '0.71rem', fontWeight: 600, backgroundColor: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '999px' }}>
                          Con borrador guardado
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: '0.81rem', color: 'var(--color-text-muted)', marginTop: '0.28rem' }}>
                      Estancia: <strong>{formatDateES(b.checkIn)}</strong> a <strong>{formatDateES(b.checkOut)}</strong> ({b.nights} {b.nights === 1 ? 'noche' : 'noches'}) · {getChannelName(b.channelId)}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', fontSize: '0.81rem', marginTop: '0.35rem' }}>
                      <span>
                        Total reserva: <strong className="inv-money">{formatCurrencyES(st.totalAmount)}</strong>
                      </span>
                      <span>
                        Ya facturado: <strong className="inv-money" style={{ color: st.invoicedAmount > 0 ? '#166534' : 'var(--color-text-muted)' }}>{formatCurrencyES(st.invoicedAmount)}</strong>
                      </span>
                      <span>
                        Pendiente: <strong className="inv-money" style={{ color: '#0369a1' }}>{formatCurrencyES(st.pendingAmount)}</strong>
                      </span>
                    </div>

                    {(st.depositCollected > 0 || st.advanceInvoiced > 0) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: '0.22rem' }}>
                        <span>
                          Anticipo cobrado: <strong className="inv-money">{formatCurrencyES(st.depositCollected)}</strong>
                        </span>
                        <span>
                          Anticipo facturado: <strong className="inv-money" style={{ color: st.advanceInvoiced > 0 ? '#92400e' : 'var(--color-text-muted)' }}>{formatCurrencyES(st.advanceInvoiced)}</strong>
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="inv-card-actions">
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
            Los borradores permanecen en esta pestaña aunque se completen sus datos hasta que confirmes la simulación o los elimines expresamente. No suman al total facturado ni al IVA.
          </div>

          {filteredDrafts.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              No hay borradores en memoria para los filtros seleccionados.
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
                          Datos completos (sin validez fiscal)
                        </span>
                      ) : (
                        <span
                          data-testid={`draft-status-incomplete-${d.id}`}
                          style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: '999px' }}
                        >
                          Datos incompletos
                        </span>
                      )}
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
                          data-testid={`confirm-delete-draft-${d.id}`}
                          style={{
                            padding: '0.46rem 0.78rem',
                            borderRadius: 'var(--radius-sm)',
                            border: 'none',
                            backgroundColor: '#dc2626',
                            color: 'white',
                            fontWeight: 700,
                            fontSize: '0.78rem',
                            cursor: 'pointer'
                          }}
                        >
                          Confirmar eliminación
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

      {/* 3. EMITIDAS SIMULADAS (F1-MEJ-004) */}
      {activeTab === 'issued' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <div style={{ ...cardStyle, display: 'flex', flexWrap: 'wrap', gap: '0.7rem', alignItems: 'end', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.7rem', alignItems: 'end' }}>
              <div style={{ minWidth: '125px' }}>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Ejercicio
                </label>
                <select value={issuedYear} onChange={(e) => setIssuedYear(e.target.value)} style={filterInputStyle} data-testid="issued-year-filter">
                  <option value="all">Todos</option>
                  <option value="2026">2026</option>
                </select>
              </div>
              <div style={{ minWidth: '150px' }}>
                <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.2rem' }}>
                  Trimestre (fecha emisión)
                </label>
                <select value={issuedQuarter} onChange={(e) => setIssuedQuarter(e.target.value)} style={filterInputStyle} data-testid="issued-quarter-filter">
                  <option value="all">Todo el año</option>
                  <option value="Q1">1T (Ene - Mar)</option>
                  <option value="Q2">2T (Abr - Jun)</option>
                  <option value="Q3">3T (Jul - Sep)</option>
                  <option value="Q4">4T (Oct - Dic)</option>
                </select>
              </div>
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
              Ordenadas de más reciente a más antigua · Documentos confirmados en modo solo consulta.
            </div>
          </div>

          {filteredIssued.length === 0 ? (
            <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--color-text-muted)', padding: '2rem' }}>
              No hay documentos simulados emitidos para los filtros seleccionados.
            </div>
          ) : (
            filteredIssued.map((inv) => {
              const houseColor = getHouseColor(inv.houseId);
              return (
                <div
                  key={inv.id}
                  className="inv-card-row"
                  style={{
                    ...cardStyle,
                    borderLeft: `4px solid ${houseColor}`
                  }}
                >
                  <div style={{ flex: 1, minWidth: '220px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: 'monospace', fontWeight: 800, color: houseColor }}>
                        {inv.simNumber}
                      </span>
                      <strong>{inv.customer?.name}</strong>
                      <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: HOUSE_COLORS[inv.houseId]?.soft || '#f8fafc', color: houseColor, padding: '2px 8px', borderRadius: '999px', border: `1px solid ${houseColor}33` }}>
                        {getHouseName(inv.houseId)}
                      </span>
                      <span style={{ fontSize: '0.71rem', fontWeight: 700, backgroundColor: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '999px' }}>
                        Simulada · {KIND_BADGE[inv.invoiceKind] || inv.invoiceKind}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.22rem' }}>
                      Emisión: <strong>{formatDateES(inv.issueDate)}</strong> · Operación: {formatDateES(inv.operationDate)} · Ref. {inv.bookingReference}
                    </div>
                    <div style={{ fontSize: '0.81rem', marginTop: '0.22rem', display: 'flex', flexWrap: 'wrap', gap: '0.7rem' }}>
                      <span>Base: <strong className="inv-money">{formatCurrencyES(inv.taxBase)}</strong></span>
                      <span>
                        IVA: <strong className="inv-money">{inv.taxTreatment === TAX_TREATMENTS.EXEMPT ? 'Exento' : `${inv.vatRate} % (${formatCurrencyES(inv.vatAmount)})`}</strong>
                      </span>
                      <span>Total: <strong className="inv-money" style={{ color: houseColor }}>{formatCurrencyES(inv.totalAmount)}</strong></span>
                    </div>
                  </div>
                  <div className="inv-card-actions">
                    <button
                      type="button"
                      onClick={() => openReadOnlyPreview(inv)}
                      data-testid={`view-issued-${inv.simNumber}`}
                      style={{
                        padding: '0.52rem 0.9rem',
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
                      <Eye size={15} /> Ver simulación
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 4. RESUMEN FISCAL AMPLIADO (F1-MEJ-007) */}
      {activeTab === 'summary' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }} data-testid="fiscal-summary-panel">
          <div style={{ ...cardStyle, display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'end' }}>
            <div style={{ minWidth: '125px' }}>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
                Ejercicio
              </label>
              <select value={summaryYear} onChange={(e) => setSummaryYear(e.target.value)} style={filterInputStyle} data-testid="summary-year">
                <option value="2026">2026</option>
                <option value="all">Todos</option>
              </select>
            </div>
            <div style={{ minWidth: '155px' }}>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
                Trimestre
              </label>
              <select value={summaryQuarter} onChange={(e) => setSummaryQuarter(e.target.value)} style={filterInputStyle} data-testid="summary-quarter">
                <option value="all">Todo el año</option>
                <option value="Q1">1T (Ene - Mar)</option>
                <option value="Q2">2T (Abr - Jun)</option>
                <option value="Q3">3T (Jul - Sep)</option>
                <option value="Q4">4T (Oct - Dic)</option>
              </select>
            </div>
            <div style={{ minWidth: '175px' }}>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.22rem' }}>
                Alojamiento
              </label>
              <select value={summaryHouse} onChange={(e) => setSummaryHouse(e.target.value)} style={filterInputStyle} data-testid="summary-house">
                <option value="all">Todos los alojamientos</option>
                {HOUSES.map((h) => (
                  <option key={h.id} value={h.id}>{getHouseName(h.id)}</option>
                ))}
              </select>
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', flex: 1, minWidth: '220px' }}>
              Criterio de imputación en simulación: <strong>fecha de emisión</strong> del documento (criterio fiscal definitivo pendiente de validación). Excluye borradores.
            </div>
          </div>

          <div className="inv-summary-kpis">
            <div style={cardStyle}>
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Total facturado</div>
              <div data-testid="summary-total" className="inv-money" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.2rem' }}>
                {formatCurrencyES(fiscalSummary.totalAmount)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Base gravada</div>
              <div data-testid="summary-taxable-base" className="inv-money" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-text)', marginTop: '0.2rem' }}>
                {formatCurrencyES(fiscalSummary.taxableBase)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>IVA repercutido</div>
              <div data-testid="summary-vat" className="inv-money" style={{ fontSize: '1.3rem', fontWeight: 800, color: '#b45309', marginTop: '0.2rem' }}>
                {formatCurrencyES(fiscalSummary.vatAmount)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Operaciones exentas</div>
              <div data-testid="summary-exempt" className="inv-money" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-secondary)', marginTop: '0.2rem' }}>
                {formatCurrencyES(fiscalSummary.exemptAmount)}
              </div>
            </div>
            <div style={cardStyle}>
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Nº documentos</div>
              <div data-testid="summary-count" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-primary)', marginTop: '0.2rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Receipt size={17} /> {fiscalSummary.documentsCount}
              </div>
            </div>
          </div>

          {/* Desglose por alojamiento y por tratamiento fiscal */}
          <div className="inv-breakdown-grid">
            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.75rem 0', fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por alojamiento
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.45rem 0.4rem' }}>Alojamiento</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>Docs.</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {['gredos', 'valles'].map((hKey) => {
                      const row = fiscalSummary.byHouse[hKey];
                      const hColor = getHouseColor(hKey);
                      return (
                        <tr key={hKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.55rem 0.4rem', fontWeight: 700, color: hColor }}>
                            {getHouseName(hKey)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem' }}>{row.documentsCount}</td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem' }}>
                            <span className="inv-money">{formatCurrencyES(row.vatAmount)}</span>
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem', fontWeight: 700 }}>
                            <span className="inv-money">{formatCurrencyES(row.totalAmount)}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={cardStyle}>
              <h3 style={{ margin: '0 0 0.75rem 0', fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                Desglose por tratamiento fiscal
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                      <th style={{ textAlign: 'left', padding: '0.45rem 0.4rem' }}>Tratamiento</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>Base</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>IVA</th>
                      <th style={{ textAlign: 'right', padding: '0.45rem 0.4rem' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {['rate10', 'rate21', 'rate0', 'exempt'].map((tKey) => {
                      const row = fiscalSummary.byTaxTreatment[tKey];
                      return (
                        <tr key={tKey} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.55rem 0.4rem', fontWeight: 600 }}>
                            {row.label} ({row.documentsCount})
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem' }}>
                            <span className="inv-money">{formatCurrencyES(row.baseAmount)}</span>
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem' }}>
                            <span className="inv-money">{tKey === 'exempt' ? 'Exento' : formatCurrencyES(row.vatAmount)}</span>
                          </td>
                          <td style={{ textAlign: 'right', padding: '0.55rem 0.4rem', fontWeight: 700 }}>
                            <span className="inv-money">{formatCurrencyES(row.totalAmount)}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {modalState.isOpen && (
        <InvoicePrepModal
          isOpen={modalState.isOpen}
          booking={modalState.booking}
          initialDraft={modalState.draft}
          readOnlyPreview={modalState.readOnlyPreview}
          invoicedAdvanceFromHistory={modalAdvanceFromHistory}
          fiscalConfig={fiscalConfig}
          onClose={closeModal}
          onSaveDraft={handleSaveDraft}
          onConfirmSimulation={handleConfirmSimulation}
        />
      )}

      {isConfigOpen && (
        <FiscalConfigModal
          isOpen={isConfigOpen}
          config={fiscalConfig}
          onSave={(nextCfg) => {
            setFiscalConfig(nextCfg);
            showTemporaryFeedback('Configuración fiscal de simulación actualizada en memoria.', 3500);
          }}
          onClose={() => setIsConfigOpen(false)}
        />
      )}
    </div>
  );
};

export default Invoicing;
