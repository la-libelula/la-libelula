import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { HOUSES, CHANNELS } from '../../utils/constants';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Select from '../ui/Select';
import DateRangePicker from '../ui/DateRangePicker';
import { differenceInDays, parseISO } from 'date-fns';
import { Save, X, Trash2, Send, Calculator, AlertTriangle, Check, Loader2, Wallet, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { calculateStayPricing, generateStayNights } from '../../utils/stayPricing';
import { fetchBookingPaymentsApi } from '../../services/invoicingApi';
import { formatCurrencyES, formatDateES, eurosToCents, centsToEuros } from '../../utils/invoicingCalculator';
import PaymentRecordModal from '../invoicing/PaymentRecordModal';

const INVOICING_ENABLED = import.meta.env.VITE_ENABLE_INVOICING === 'true';

const BookingForm = ({ onClose, initialData = null }) => {
    const {
        addBooking,
        updateBooking,
        deleteBooking,
        sendToViajeros,
        bookings,
        houses,
        calendarSettings,
        pricingSeasons,
        pricingSpecialPeriods,
        calendarBlocks,
        calendarBlocksLoading,
        calendarBlocksError,
        loading
    } = useApp();
    const [isSaving, setIsSaving] = useState(false);
    const { session } = useAuth();
    const navigate = useNavigate();
    const [isSending, setIsSending] = useState(false);
    const [sentStatus, setSentStatus] = useState(null); // 'success' | 'error' | null
    const [suggestedState, setSuggestedState] = useState(null);

    // F6.3.4: Integración de cobros efectivos compartidos con Facturación (invoicing_payments)
    const [bookingPayments, setBookingPayments] = useState([]);
    const [paymentsLoading, setPaymentsLoading] = useState(false);
    const [paymentsError, setPaymentsError] = useState('');
    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [showPaymentsHistory, setShowPaymentsHistory] = useState(false);

    const loadBookingPayments = useCallback(async () => {
        if (!INVOICING_ENABLED || !initialData?.id || !session?.access_token) return;
        setPaymentsLoading(true);
        setPaymentsError('');
        try {
            const list = await fetchBookingPaymentsApi(initialData.id);
            setBookingPayments(Array.isArray(list) ? list : []);
        } catch (err) {
            setPaymentsError(err?.message || 'No se pudieron cargar los cobros.');
        } finally {
            setPaymentsLoading(false);
        }
    }, [initialData?.id, session?.access_token]);

    useEffect(() => {
        loadBookingPayments();
    }, [loadBookingPayments]);

    // FASE P7-E5A.9A: Carga e integración de Suplementos de Paquete
    const [packageSupplements, setPackageSupplements] = useState([]);
    const [packageSupplementsLoading, setPackageSupplementsLoading] = useState(false);
    const [packageSupplementsError, setPackageSupplementsError] = useState(null);
    const [packageSupplementsFetched, setPackageSupplementsFetched] = useState(false);

    const fetchPackageSupplements = useCallback(async () => {
        setPackageSupplementsLoading(true);
        setPackageSupplementsError(null);
        try {
            const headers = {};
            if (session?.access_token) {
                headers['Authorization'] = `Bearer ${session.access_token}`;
            }
            const res = await fetch('/api/pricing-package-supplements?is_active=true', {
                headers,
                cache: 'no-store'
            });
            if (res.ok) {
                const data = await res.json();
                setPackageSupplements(Array.isArray(data) ? data : []);
                setPackageSupplementsFetched(true);
                setPackageSupplementsError(null);
                return { success: true, count: Array.isArray(data) ? data.length : 0 };
            }
            let errMsg = `Error del servidor al recuperar suplementos (HTTP ${res.status}).`;
            const errPayload = await res.json().catch(() => ({}));
            if (errPayload?.error) errMsg = errPayload.error;
            setPackageSupplements([]);
            setPackageSupplementsFetched(false);
            setPackageSupplementsError(errMsg);
            return { success: false, error: errMsg };
        } catch (err) {
            const errMsg = `Error de red al recuperar suplementos: ${err.message}`;
            setPackageSupplements([]);
            setPackageSupplementsFetched(false);
            setPackageSupplementsError(errMsg);
            return { success: false, error: errMsg };
        } finally {
            setPackageSupplementsLoading(false);
        }
    }, [session?.access_token]);

    useEffect(() => {
        if (!packageSupplementsFetched && !packageSupplementsLoading && !packageSupplementsError) {
            fetchPackageSupplements();
        }
    }, [packageSupplementsFetched, packageSupplementsLoading, packageSupplementsError, fetchPackageSupplements]);

    const [formData, setFormData] = useState({
        houseId: HOUSES[0].id,
        guestName: '',
        guestPhone: '',
        checkIn: '',
        checkOut: '',
        channelId: CHANNELS[0].id,
        totalAmount: '',
        netIncome: 0,
        deposit: 0,
        status: 'confirmed'
    });

    useEffect(() => {
        if (initialData) {
            setFormData({
                ...initialData,
                // Usar directamente guestName y guestPhone que ahora vienen limpios del Context
                guestName: initialData.guestName || '',
                guestPhone: initialData.guestPhone || ''
            });
        }
    }, [initialData]);

    const handleChange = (e) => {
        const { name, value } = e.target;
        if (name === 'houseId' || name === 'channelId' || name === 'checkIn' || name === 'checkOut') {
            setSuggestedState(null);
        }
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    // Clave contextual para invalidar instantáneamente cualquier sugerencia obsoleta
    // incluso si cambian props (initialData) o campos sin remontar el componente.
    const currentSuggestionKey = `${initialData?.id ?? 'new'}|${formData.houseId}|${formData.checkIn}|${formData.checkOut}|${formData.channelId}`;

    useEffect(() => {
        setSuggestedState(null);
    }, [initialData, formData.houseId, formData.checkIn, formData.checkOut, formData.channelId]);

    const currentHouseObj = Array.isArray(houses)
        ? houses.find(h => h.id === formData.houseId) || null
        : null;

    const isPricingDataIncomplete = Boolean(
        loading ||
        packageSupplementsLoading ||
        Boolean(packageSupplementsError) ||
        !packageSupplementsFetched ||
        !formData.houseId ||
        !currentHouseObj ||
        !Array.isArray(bookings) ||
        !Array.isArray(calendarSettings) ||
        !Array.isArray(pricingSeasons) ||
        !Array.isArray(pricingSpecialPeriods)
    );

    const validNightsList = (formData.checkIn && formData.checkOut)
        ? generateStayNights(formData.checkIn, formData.checkOut)
        : null;
    const validNightsCount = validNightsList ? validNightsList.length : 0;

    const activeSuggestion = (suggestedState && suggestedState.contextKey === currentSuggestionKey)
        ? suggestedState
        : null;

    const formatEuro = (val) => {
        if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
        const num = Number(val);
        if (Number.isInteger(num)) return `${num} €`;
        return `${num.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    };

    const formatPricingMethod = (method) => {
        if (method === 'out_of_season_daily') return 'Suma diaria orientativa (Tarifa Maestra / Ajustes)';
        if (method === 'daily') return 'Tarifa diaria';
        if (method === 'weekly_package') return 'Paquete semanal';
        if (method === 'weekly_prorated') return 'Paquete semanal proporcional';
        if (method === 'monthly_package') return 'Paquete mensual';
        if (method === 'monthly_prorated') return 'Paquete mensual proporcional';
        if (method === 'custom_mix') return 'Combinación óptima (paquetes + noches)';
        return 'Sin tarifa aplicable';
    };

    const formatReasonWarning = (reason, res) => {
        if (reason === 'INVALID_DATE_RANGE') {
            return 'El rango de fechas no es válido (la salida debe ser posterior a la entrada).';
        }
        if (reason === 'OUT_OF_SEASON') {
            return 'Fechas sin temporada: una o más noches no pertenecen a ninguna Temporada Base configurada.';
        }
        if (reason === 'BLOCKED_DATES') {
            return 'Fechas bloqueadas: una o más noches están cerradas manualmente en el calendario.';
        }
        if (reason === 'OCCUPIED_DATES') {
            return 'Fechas ocupadas: una o más noches coinciden con otra reserva en los datos cargados.';
        }
        if (reason === 'MIN_STAY_NOT_MET') {
            const req = res?.minStayRequired || 2;
            const n = res?.nightsCount ?? 0;
            return `Estancia mínima no alcanzada: se requieren al menos ${req} ${req === 1 ? 'noche' : 'noches'} (seleccionadas: ${n}).`;
        }
        if (reason === 'INVALID_DAILY_PRICE') {
            return 'Precio diario inválido: alguna noche carece de tarifa válida configurada.';
        }
        return reason;
    };

    const handleCalculateSuggestion = () => {
        if (!formData.checkIn || !formData.checkOut) {
            return;
        }
        if (isPricingDataIncomplete) {
            setSuggestedState({
                contextKey: currentSuggestionKey,
                incompleteData: true,
                result: null
            });
            return;
        }
        const result = calculateStayPricing({
            houseId: formData.houseId,
            checkIn: formData.checkIn,
            checkOut: formData.checkOut,
            house: currentHouseObj,
            calendarSettings,
            pricingSeasons,
            pricingSpecialPeriods,
            bookings,
            defaultMinStay: 2,
            excludeBookingId: initialData?.id ?? null,
            allowOutOfSeason: true,
            packageSupplements
        });
        setSuggestedState({
            contextKey: currentSuggestionKey,
            incompleteData: false,
            result
        });
    };

    const handleApplySuggestion = () => {
        if (
            !activeSuggestion ||
            activeSuggestion.contextKey !== currentSuggestionKey ||
            activeSuggestion.incompleteData ||
            isPricingDataIncomplete
        ) {
            return;
        }
        const res = activeSuggestion.result;
        if (
            !res ||
            res.isEligible !== true ||
            typeof res.totalPrice !== 'number' ||
            !Number.isFinite(res.totalPrice) ||
            res.totalPrice <= 0
        ) {
            return;
        }
        setFormData(prev => ({
            ...prev,
            totalAmount: String(res.totalPrice)
        }));
    };

    // Validación integral de solapamientos con reservas y bloqueos (Fase C10.1)
    const checkOverlapConflict = (start, end, houseId, excludeId = null) => {
        const startDate = new Date(start);
        const endDate = new Date(end);

        // 1. Conflicto con reservas existentes en la misma casa [check_in, check_out)
        const overlappingBooking = (bookings || []).find(b => {
            if (b.id === excludeId) return false;
            if ((b.houseId || b.house_id) !== houseId) return false;
            const bStart = new Date(b.checkIn || b.check_in);
            const bEnd = new Date(b.checkOut || b.check_out);
            return startDate < bEnd && endDate > bStart;
        });

        if (overlappingBooking) {
            return { hasConflict: true, type: 'booking', details: overlappingBooking };
        }

        // 2. Conflicto con bloqueos de fechas de la misma casa [check_in, check_out)
        const overlappingBlock = (calendarBlocks || []).find(cb => {
            if ((cb.houseId || cb.house_id) !== houseId) return false;
            const cbStart = new Date(cb.checkIn || cb.check_in);
            const cbEnd = new Date(cb.checkOut || cb.check_out);
            return startDate < cbEnd && endDate > cbStart;
        });

        if (overlappingBlock) {
            return { hasConflict: true, type: 'block', details: overlappingBlock };
        }

        return { hasConflict: false, type: null, details: null };
    };

    const handleDelete = async () => {
        if (window.confirm('¿Realmente quieres anular esta reserva?')) {
            try {
                await deleteBooking(initialData.id);
                onClose();
            } catch (err) {
                console.error('Error al anular reserva:', err);
                alert(err.message || 'Error al anular la reserva en la base de datos.');
            }
        }
    };

    const handleSendToViajeros = async () => {
        if (!initialData) return;
        
        setIsSending(true);
        setSentStatus(null);
        
        const result = await sendToViajeros(initialData);
        
        setIsSending(false);
        if (result.success) {
            setSentStatus('success');
            setTimeout(() => setSentStatus(null), 3000);
            alert('¡Reserva enviada con éxito al sistema de Viajeros!');
        } else {
            setSentStatus('error');
            alert('Error al enviar: ' + result.error);
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (isSaving) return;

        if (!formData.guestName || !formData.checkIn || !formData.checkOut || !formData.totalAmount) {
            alert('Por favor completa todos los campos obligatorios');
            return;
        }

        if (new Date(formData.checkIn) >= new Date(formData.checkOut)) {
            alert('La fecha de salida debe ser posterior a la de entrada');
            return;
        }

        // Validación de seguridad de consulta de bloqueos (Fase C10.1 - Instrucción 8)
        if (calendarBlocksLoading) {
            alert('Comprobando disponibilidad de fechas bloqueadas, por favor espera un momento...');
            return;
        }
        if (calendarBlocksError) {
            alert(`No se pudo verificar la disponibilidad de fechas bloqueadas (${calendarBlocksError}). Por seguridad, revisa la conexión antes de guardar.`);
            return;
        }

        const overlapCheck = checkOverlapConflict(formData.checkIn, formData.checkOut, formData.houseId, initialData?.id);
        if (overlapCheck.hasConflict) {
            if (overlapCheck.type === 'block') {
                alert('¡Conflicto con fechas bloqueadas! El periodo seleccionado coincide con un bloqueo de calendario activo para esta casa.');
            } else {
                alert('¡Conflicto de fechas! Esta casa ya tiene una reserva activa en esos días.');
            }
            return;
        }

        // Preparar el nombre "empaquetado" con la info extra conservando la etiqueta existente si la hubiera
        let finalPackedName = formData.guestName.trim();
        if (formData.guestPhone) {
            finalPackedName += ` (Tel: ${formData.guestPhone.trim()})`;
        }
        // Conservar policyLabel si venía de la reserva web original, para no perderla en la DB
        if (initialData?.policyLabel) {
            finalPackedName += ` [${initialData.policyLabel}]`;
        }

        const dataToSave = {
            ...formData,
            totalAmount: parseFloat(formData.totalAmount),
            netIncome: parseFloat(formData.netIncome),
            deposit: parseFloat(formData.deposit) || 0,
            guestName: finalPackedName
        };
        
        // Limpiar fields virtuales o auxiliares antes de enviarlos a AppContext/DB
        delete dataToSave.guestPhone;
        delete dataToSave.policyLabel;

        setIsSaving(true);
        try {
            if (initialData) {
                await updateBooking(initialData.id, dataToSave);
            } else {
                await addBooking(dataToSave);
            }
            onClose();
        } catch (err) {
            console.error('Error al guardar reserva:', err);
            alert(err.message || 'Error al guardar la reserva en la base de datos.');
        } finally {
            setIsSaving(false);
        }
    };

    const paymentSummary = useMemo(() => {
        const grossTotalNum = Number(formData.totalAmount) || 0;
        const grossTotalCents = Math.max(0, eurosToCents(grossTotalNum) || 0);
        const depositNum = Number(formData.deposit) || 0;
        let collectedCents = 0;
        let platformNetCents = 0;
        let invoicedPaymentsCount = 0;
        let uninvoicedCustomerPaymentsCount = 0;

        for (const p of bookingPayments) {
            const c = Number(p.amountCents ?? eurosToCents(p.amount || 0)) || 0;
            if (p.paymentScope === 'gross_customer') {
                collectedCents += c;
                if (p.movementType === 'payment' && !p.isReversed) {
                    if (p.invoicedDocumentNumber) invoicedPaymentsCount += 1;
                    else uninvoicedCustomerPaymentsCount += 1;
                }
            } else if (p.paymentScope === 'platform_net_payout') {
                platformNetCents += c;
            }
        }
        const safeCollectedCents = Math.max(0, collectedCents);
        const pendingCents = Math.max(0, grossTotalCents - safeCollectedCents);
        return {
            totalAmount: centsToEuros(grossTotalCents),
            requestedDeposit: Number(depositNum.toFixed(2)),
            totalCollected: centsToEuros(safeCollectedCents),
            pendingToCollect: centsToEuros(pendingCents),
            platformNetRecorded: centsToEuros(Math.max(0, platformNetCents)),
            invoicedPaymentsCount,
            uninvoicedCustomerPaymentsCount
        };
    }, [bookingPayments, formData.totalAmount, formData.deposit]);

    const isPlatformChannel =
        formData.channelId === 'booking' || formData.channelId === 'airbnb';

    const paymentModalBookingObj = useMemo(() => {
        if (!initialData?.id) return null;
        return {
            id: initialData.id,
            reference: `RES-${String(initialData.id).slice(0, 8).toUpperCase()}`,
            houseId: formData.houseId,
            channelId: formData.channelId,
            guestName: formData.guestName || initialData.guestName || 'Huésped',
            checkIn: formData.checkIn || initialData.checkIn,
            checkOut: formData.checkOut || initialData.checkOut,
            totalAmount: paymentSummary.totalAmount,
            netIncome: Number(formData.netIncome) || 0,
            deposit: paymentSummary.requestedDeposit,
            totalCollected: paymentSummary.totalCollected,
            pendingToCollect: paymentSummary.pendingToCollect,
            payments: bookingPayments
        };
    }, [initialData, formData, paymentSummary, bookingPayments]);

    return (
        <>
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {calendarBlocksError && (
                <div style={{
                    padding: '0.75rem 1rem',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: 'var(--radius-md)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    color: '#b91c1c',
                    fontSize: '0.85rem'
                }}>
                    <AlertTriangle size={18} style={{ flexShrink: 0 }} />
                    <span>Aviso de seguridad: No se pudo verificar la lista de fechas bloqueadas ({calendarBlocksError}).</span>
                </div>
            )}
            
            {/* SECCIÓN: DETALLES ALOJAMIENTO */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <Select
                    label="Casa Rural"
                    name="houseId"
                    value={formData.houseId}
                    onChange={handleChange}
                    options={HOUSES.map(h => ({ value: h.id, label: h.name }))}
                />
                <Select
                    label="Canal de Reserva"
                    name="channelId"
                    value={formData.channelId}
                    onChange={handleChange}
                    options={CHANNELS.map(c => ({ value: c.id, label: c.name }))}
                />
            </div>

            {/* SECCIÓN: CLIENTE */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: '1rem' }}>
                <Input
                    label="Nombre del Cliente"
                    name="guestName"
                    value={formData.guestName}
                    onChange={handleChange}
                    required
                    placeholder="Ej: Juan Pérez"
                />
                <Input
                    label="Teléfono"
                    name="guestPhone"
                    value={formData.guestPhone}
                    onChange={handleChange}
                    placeholder="Ej: 666777888"
                />
            </div>

            <DateRangePicker
                label="Fechas de Estancia"
                checkIn={formData.checkIn}
                checkOut={formData.checkOut}
                onChange={({ checkIn, checkOut }) => {
                    setSuggestedState(null);
                    setFormData(prev => ({ ...prev, checkIn, checkOut }));
                }}
                required
            />

            {/* FILA COMPACTA: NOCHES + BOTÓN CALCULAR PRECIO SUGERIDO (FASE P6-C) */}
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.6rem',
                    marginTop: '-0.5rem'
                }}
            >
                <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                    {validNightsCount > 0 ? (
                        <span>
                            Estancia seleccionada: <strong style={{ color: 'var(--color-primary)' }}>{validNightsCount} {validNightsCount === 1 ? 'noche' : 'noches'}</strong>
                        </span>
                    ) : (
                        <span>Selecciona entrada y salida para calcular tarifa sugerida</span>
                    )}
                </div>

                <button
                    type="button"
                    onClick={handleCalculateSuggestion}
                    disabled={!formData.checkIn || !formData.checkOut || packageSupplementsLoading}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        padding: '0.45rem 0.85rem',
                        borderRadius: '10px',
                        border: '1px solid var(--color-primary)',
                        backgroundColor: 'white',
                        color: 'var(--color-primary)',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        cursor: (!formData.checkIn || !formData.checkOut || packageSupplementsLoading) ? 'not-allowed' : 'pointer',
                        opacity: (!formData.checkIn || !formData.checkOut || packageSupplementsLoading) ? 0.5 : 1,
                        transition: 'all 0.2s'
                    }}
                >
                    {packageSupplementsLoading ? (
                        <>
                            <Loader2 size={15} className="animate-spin" />
                            Cargando suplementos...
                        </>
                    ) : (
                        <>
                            <Calculator size={15} />
                            Calcular precio sugerido
                        </>
                    )}
                </button>
            </div>

            {/* PANEL DE RESULTADO DE PRECIO SUGERIDO BAJO DEMANDA */}
            {activeSuggestion && (
                <div
                    style={{
                        padding: '0.85rem 1rem',
                        borderRadius: '12px',
                        border: '1px dashed var(--color-primary)',
                        backgroundColor: 'var(--color-surface)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.6rem',
                        fontSize: '0.82rem'
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#92400e', backgroundColor: '#fffbeb', border: '1px solid #fde68a', padding: '2px 8px', borderRadius: '20px' }}>
                            Precio orientativo con datos cargados · Disponibilidad no verificada
                        </span>
                        <button
                            type="button"
                            onClick={() => setSuggestedState(null)}
                            title="Cerrar sugerencia"
                            style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', padding: '2px' }}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    {packageSupplementsError ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', padding: '0.65rem 0.85rem', borderRadius: '8px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, fontSize: '0.8rem' }}>
                                <AlertTriangle size={15} style={{ flexShrink: 0, color: '#dc2626' }} />
                                <span>Error al sincronizar suplementos de paquete</span>
                            </div>
                            <div style={{ fontSize: '0.76rem', color: '#7f1d1d', lineHeight: 1.4 }}>
                                No se puede calcular el precio sugerido con garantías debido a un fallo al recuperar los suplementos de paquete: <strong>{packageSupplementsError}</strong>. Para evitar presupuestos incompletos, el cálculo de precio sugerido permanece bloqueado.
                            </div>
                            <div>
                                <button
                                    type="button"
                                    onClick={() => fetchPackageSupplements()}
                                    disabled={packageSupplementsLoading}
                                    style={{
                                        padding: '0.35rem 0.75rem',
                                        borderRadius: '6px',
                                        border: '1px solid #dc2626',
                                        backgroundColor: '#fee2e2',
                                        color: '#991b1b',
                                        fontSize: '0.74rem',
                                        fontWeight: 700,
                                        cursor: packageSupplementsLoading ? 'not-allowed' : 'pointer'
                                    }}
                                >
                                    {packageSupplementsLoading ? 'Reintentando...' : 'Reintentar carga de suplementos'}
                                </button>
                            </div>
                        </div>
                    ) : (activeSuggestion.incompleteData || isPricingDataIncomplete || !activeSuggestion.result) ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#991b1b', fontWeight: 600 }}>
                            {loading || packageSupplementsLoading ? (
                                <>
                                    <Loader2 size={15} className="animate-spin" />
                                    <span>Cargando datos de tarifas y suplementos...</span>
                                </>
                            ) : (
                                <>
                                    <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                                    <span>No se puede verificar el precio sugerido con los datos disponibles en este momento.</span>
                                </>
                            )}
                        </div>
                    ) : (() => {
                        const res = activeSuggestion.result;
                        const pkg = res.breakdown?.packageBreakdown;
                        const canApply = res.isEligible === true && typeof res.totalPrice === 'number' && Number.isFinite(res.totalPrice) && res.totalPrice > 0;

                        return (
                            <>
                                {res.isOutOfSeason && (
                                    <div style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.5rem',
                                        padding: '0.45rem 0.65rem',
                                        borderRadius: '8px',
                                        backgroundColor: '#fffbeb',
                                        border: '1px solid #fde68a',
                                        color: '#92400e',
                                        fontSize: '0.76rem',
                                        fontWeight: 600
                                    }}>
                                        <AlertTriangle size={14} style={{ flexShrink: 0, color: '#d97706' }} />
                                        <span>Presupuesto orientativo sin Temporada Base: calculado por suma diaria con Tarifas Maestras / Ajustes manuales (sin descuentos de paquete).</span>
                                    </div>
                                )}

                                {/* Resumen de importe, método y estancia mínima */}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}>
                                    <div>
                                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                                            {res.isOutOfSeason ? 'Importe orientativo sin temporada' : 'Importe sugerido'} ({res.nightsCount} {res.nightsCount === 1 ? 'noche' : 'noches'})
                                        </div>
                                        <div style={{ fontSize: '1.15rem', fontWeight: 800, color: canApply ? 'var(--color-primary)' : 'var(--color-text-muted)' }}>
                                            {canApply ? formatEuro(res.totalPrice) : 'Sin precio sugerido aplicable'}
                                        </div>
                                    </div>

                                    {canApply && (
                                        <button
                                            type="button"
                                            onClick={handleApplySuggestion}
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '0.4rem',
                                                padding: '0.5rem 0.9rem',
                                                borderRadius: '10px',
                                                border: 'none',
                                                backgroundColor: 'var(--color-primary)',
                                                color: 'white',
                                                fontSize: '0.8rem',
                                                fontWeight: 700,
                                                cursor: 'pointer'
                                            }}
                                        >
                                            <Check size={15} />
                                            Aplicar precio sugerido
                                        </button>
                                    )}
                                </div>

                                {/* Metadatos de método, estancia mínima y desglose */}
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 1rem', color: 'var(--color-text)', fontSize: '0.78rem' }}>
                                    <div>
                                        <span style={{ color: 'var(--color-text-muted)' }}>Método: </span>
                                        <strong>{formatPricingMethod(res.pricingMethod)}</strong>
                                    </div>
                                    <div>
                                        <span style={{ color: 'var(--color-text-muted)' }}>Mínimo requerido: </span>
                                        <strong>
                                            {res.minStayRequired > 0 && res.breakdown?.nights?.some(n => n.hasSeason)
                                                ? `${res.minStayRequired} ${res.minStayRequired === 1 ? 'noche' : 'noches'}`
                                                : '—'}
                                        </strong>
                                    </div>
                                    {res.breakdown?.dailySum !== null && (
                                        <div>
                                            <span style={{ color: 'var(--color-text-muted)' }}>Suma diaria base: </span>
                                            <strong>{formatEuro(res.breakdown.dailySum)}</strong>
                                        </div>
                                    )}
                                </div>

                                {pkg ? (
                                    <div style={{ fontSize: '0.76rem', color: 'var(--color-text)', backgroundColor: 'rgba(46, 90, 53, 0.06)', padding: '0.55rem 0.75rem', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <div>
                                                <strong>Precio base paquete: </strong>
                                                <span>{formatEuro(pkg.basePackagePrice)}</span>
                                            </div>
                                            {pkg.supplementTotal > 0 && (
                                                <div style={{ color: '#b45309', fontWeight: 700 }}>
                                                    + {formatEuro(pkg.supplementTotal)} suplementos
                                                </div>
                                            )}
                                            <div>
                                                <strong>Total sugerido: </strong>
                                                <span style={{ color: 'var(--color-primary)', fontWeight: 800 }}>{formatEuro(res.totalPrice)}</span>
                                            </div>
                                        </div>
                                        {pkg.description && (
                                            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>
                                                {pkg.description}
                                            </div>
                                        )}
                                        {Array.isArray(pkg.supplements) && pkg.supplements.length > 0 && (
                                            <div style={{ marginTop: '0.2rem', paddingTop: '0.35rem', borderTop: '1px dashed rgba(46, 90, 53, 0.2)' }}>
                                                <div style={{ fontWeight: 700, fontSize: '0.73rem', marginBottom: '0.15rem' }}>Suplementos aplicados en el paquete:</div>
                                                <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.72rem', display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                                                    {pkg.supplements.map((s, idx) => (
                                                        <li key={idx}>
                                                            <strong>{s.date}</strong> — {s.name}: <span style={{ color: '#b45309', fontWeight: 700 }}>+{formatEuro(s.amount)}</span> <span style={{ color: 'var(--color-text-muted)', fontSize: '0.7rem' }}>({s.applies_to === 'both' ? 'Semanal/Mensual' : s.applies_to === 'monthly' ? 'Solo Mensual' : 'Solo Semanal'})</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    res.pricingMethod === 'daily' && (
                                        <div style={{ fontSize: '0.76rem', color: 'var(--color-text)', backgroundColor: 'rgba(0, 0, 0, 0.03)', padding: '0.45rem 0.65rem', borderRadius: '8px' }}>
                                            <strong>Tarifa diaria: </strong>
                                            {res.nightsCount} {res.nightsCount === 1 ? 'noche calculada' : 'noches calculadas'} por suma diaria ({formatEuro(res.totalPrice)})
                                        </div>
                                    )
                                )}

                                {/* Advertencias si no es elegible */}
                                {!res.isEligible && res.reasons?.length > 0 && (
                                    <div style={{ padding: '0.6rem 0.75rem', borderRadius: '8px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.25rem', fontSize: '0.78rem' }}>
                                            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                                            <span>Advertencias detectadas en los datos cargados:</span>
                                        </div>
                                        <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.76rem', display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                                            {res.reasons.map(r => (
                                                <li key={r}>{formatReasonWarning(r, res)}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </>
                        );
                    })()}
                </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <Input
                    label="Importe Total (€)"
                    type="number"
                    name="totalAmount"
                    value={formData.totalAmount}
                    onChange={handleChange}
                    required
                    step="0.01"
                />
                <Input
                    label="Anticipo / Prereserva (€)"
                    type="number"
                    name="deposit"
                    value={formData.deposit}
                    onChange={handleChange}
                    step="0.01"
                />
            </div>

            <div>
                <Input
                    label="Ingreso Neto Real (€)"
                    type="number"
                    name="netIncome"
                    value={formData.netIncome}
                    onChange={handleChange}
                    required
                    step="0.01"
                    title="Se calcula automáticamente pero puedes modificarlo manualmente"
                />
            </div>

            <div style={{ padding: '1rem', backgroundColor: 'var(--color-primary-light)', color: 'white', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', opacity: 0.9 }}>
                <div style={{ fontSize: '0.875rem' }}>
                    <div>Total: {parseFloat(formData.totalAmount || 0).toFixed(2)}€</div>
                    <div>Anticipo: {parseFloat(formData.deposit || 0).toFixed(2)}€</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: '0.875rem', display: 'block' }}>Beneficio Neto:</span>
                    <span style={{ fontSize: '1.5rem', fontWeight: 700 }}>
                        {parseFloat(formData.netIncome || 0).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' })}
                    </span>
                </div>
            </div>

            {/* F6.3.4: Apartado compacto «Cobros de la reserva» (fuente única: invoicing_payments) */}
            {INVOICING_ENABLED && (
                <div
                    data-testid="booking-payments-section"
                    style={{
                        border: '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-md)',
                        padding: '0.85rem 0.95rem',
                        backgroundColor: 'var(--color-surface)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.6rem'
                    }}
                >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, fontSize: '0.88rem', color: 'var(--color-primary)' }}>
                            <Wallet size={16} /> Cobros de la reserva
                        </div>
                        {initialData?.id && (
                            <div style={{ display: 'inline-flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                                <button
                                    type="button"
                                    onClick={() => setShowPaymentModal(true)}
                                    data-testid="booking-record-payment-btn"
                                    style={{
                                        padding: '0.38rem 0.78rem',
                                        borderRadius: 'var(--radius-sm)',
                                        border: 'none',
                                        backgroundColor: 'var(--color-primary)',
                                        color: 'white',
                                        fontWeight: 700,
                                        fontSize: '0.78rem',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '0.32rem'
                                    }}
                                >
                                    <Wallet size={13} /> Registrar cobro
                                </button>
                                {!isPlatformChannel && paymentSummary.uninvoicedCustomerPaymentsCount > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onClose?.();
                                            navigate('/invoicing');
                                        }}
                                        data-testid="booking-goto-invoicing-btn"
                                        style={{
                                            padding: '0.38rem 0.72rem',
                                            borderRadius: 'var(--radius-sm)',
                                            border: '1px solid var(--color-primary)',
                                            backgroundColor: 'white',
                                            color: 'var(--color-primary)',
                                            fontWeight: 600,
                                            fontSize: '0.77rem',
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.3rem'
                                        }}
                                    >
                                        <FileText size={13} /> Preparar factura
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {!initialData?.id ? (
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                            Guarda primero la reserva para poder registrar cobros efectivos vinculados (evita cobros huérfanos).
                        </div>
                    ) : (
                        <>
                            {paymentsError && (
                                <div style={{ fontSize: '0.76rem', color: '#991b1b', backgroundColor: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', padding: '0.4rem 0.6rem' }}>
                                    {paymentsError}
                                </div>
                            )}

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.5rem', fontSize: '0.79rem' }}>
                                <div style={{ backgroundColor: '#f8fafc', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid var(--color-border)' }}>
                                    <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Total alojamiento</div>
                                    <strong style={{ fontSize: '0.92rem' }}>{formatCurrencyES(paymentSummary.totalAmount)}</strong>
                                </div>
                                <div style={{ backgroundColor: '#f8fafc', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid var(--color-border)' }}>
                                    <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Señal solicitada</div>
                                    <strong style={{ fontSize: '0.92rem' }}>{formatCurrencyES(paymentSummary.requestedDeposit)}</strong>
                                </div>
                                <div style={{ backgroundColor: '#f0fdf4', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #bbf7d0' }}>
                                    <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#166534', textTransform: 'uppercase' }}>Cobrado huésped</div>
                                    <strong data-testid="booking-total-collected" style={{ fontSize: '0.92rem', color: '#166534' }}>
                                        {paymentsLoading ? '...' : formatCurrencyES(paymentSummary.totalCollected)}
                                    </strong>
                                </div>
                                <div style={{ backgroundColor: '#fffbeb', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #fde68a' }}>
                                    <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#92400e', textTransform: 'uppercase' }}>Pendiente cobro</div>
                                    <strong data-testid="booking-pending-collect" style={{ fontSize: '0.92rem', color: '#92400e' }}>
                                        {paymentsLoading ? '...' : formatCurrencyES(paymentSummary.pendingToCollect)}
                                    </strong>
                                </div>
                            </div>

                            {isPlatformChannel && paymentSummary.platformNetRecorded > 0 && (
                                <div style={{ fontSize: '0.75rem', color: '#0369a1', backgroundColor: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '6px', padding: '0.35rem 0.6rem' }}>
                                    Liquidación neta de plataforma registrada (informativa): <strong>{formatCurrencyES(paymentSummary.platformNetRecorded)}</strong>
                                </div>
                            )}

                            {/* Historial compacto desplegable */}
                            <div>
                                <button
                                    type="button"
                                    onClick={() => setShowPaymentsHistory((v) => !v)}
                                    data-testid="toggle-booking-payments-history"
                                    style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: '0.2rem 0',
                                        width: '100%',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        cursor: 'pointer',
                                        fontSize: '0.77rem',
                                        fontWeight: 600,
                                        color: 'var(--color-text-muted)'
                                    }}
                                >
                                    <span>Historial de cobros ({bookingPayments.length})</span>
                                    {showPaymentsHistory ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                </button>

                                {showPaymentsHistory && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.35rem' }}>
                                        {bookingPayments.length === 0 ? (
                                            <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', padding: '0.45rem 0.6rem', backgroundColor: '#f8fafc', borderRadius: '6px' }}>
                                                Sin cobros efectivos registrados. La señal solicitada no se considera cobrada hasta registrarla.
                                            </div>
                                        ) : (
                                            bookingPayments.map((p) => (
                                                <div
                                                    key={p.id}
                                                    style={{
                                                        display: 'flex',
                                                        justifyContent: 'space-between',
                                                        alignItems: 'center',
                                                        flexWrap: 'wrap',
                                                        gap: '0.4rem',
                                                        padding: '0.42rem 0.6rem',
                                                        borderRadius: '6px',
                                                        border: '1px solid var(--color-border)',
                                                        backgroundColor: p.isReversed ? '#f8fafc' : 'white',
                                                        fontSize: '0.76rem'
                                                    }}
                                                >
                                                    <div>
                                                        <strong>{formatDateES(p.paymentDate)}</strong> ·{' '}
                                                        <strong style={{ color: p.movementType === 'reversal' ? '#991b1b' : '#166534' }}>
                                                            {formatCurrencyES(p.amount)}
                                                        </strong>{' '}
                                                        · {p.paymentMethodLabel}
                                                    </div>
                                                    <div style={{ display: 'inline-flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                                                        <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: '999px', backgroundColor: p.paymentScope === 'platform_net_payout' ? '#e0f2fe' : '#f0fdf4', color: p.paymentScope === 'platform_net_payout' ? '#0369a1' : '#166534' }}>
                                                            {p.paymentScope === 'platform_net_payout' ? 'Liquidación plataforma' : 'Cobro cliente'}
                                                        </span>
                                                        {p.isReversed && (
                                                            <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: '999px', backgroundColor: '#e2e8f0', color: '#475569' }}>
                                                                Revertido
                                                            </span>
                                                        )}
                                                        {p.invoicedDocumentNumber && (
                                                            <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: '999px', backgroundColor: '#dcfce7', color: '#166534' }}>
                                                                Facturado ({p.invoicedDocumentNumber})
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>
            )}

            <div style={{ 
                display: 'flex', 
                flexDirection: 'column', 
                gap: '0.75rem', 
                marginTop: '1.5rem',
                borderTop: '1px solid var(--color-border)',
                padding: '1.25rem',
                backgroundColor: 'rgba(0,0,0,0.02)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.02)'
            }}>
                {initialData && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <Button 
                            type="button" 
                            onClick={handleDelete} 
                            style={{ backgroundColor: '#ef4444', color: 'white', borderColor: '#ef4444', width: '100%', justifyContent: 'center' }}
                            size="lg"
                        >
                            <Trash2 size={20} style={{ marginRight: '0.5rem' }} />
                            Anular Reserva
                        </Button>
                        <Button 
                            type="button" 
                            onClick={handleSendToViajeros} 
                            disabled={isSending}
                            icon={Send}
                            style={{ 
                                backgroundColor: sentStatus === 'success' ? '#10b981' : 'var(--color-secondary)',
                                color: 'white',
                                width: '100%',
                                justifyContent: 'center'
                            }}
                            size="lg"
                        >
                            {isSending ? 'Enviando...' : sentStatus === 'success' ? 'Enviado' : 'Enviar a Registro (v2.1)'}
                        </Button>
                    </div>
                )}
                
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginTop: '0.5rem' }}>
                    <Button type="button" variant="secondary" onClick={onClose} style={{ width: '100%', justifyContent: 'center' }}>
                        Cerrar
                    </Button>
                    <Button type="submit" icon={isSaving ? Loader2 : Save} disabled={isSaving} style={{ width: '100%', justifyContent: 'center' }}>
                        {isSaving ? 'Guardando...' : (initialData ? 'Actualizar' : 'Guardar')}
                    </Button>
                </div>
            </div>
        </form>
        {INVOICING_ENABLED && showPaymentModal && paymentModalBookingObj && (
            <PaymentRecordModal
                isOpen={showPaymentModal}
                booking={paymentModalBookingObj}
                houseName={HOUSES.find((h) => h.id === formData.houseId)?.name || formData.houseId}
                onClose={() => setShowPaymentModal(false)}
                onPaymentsChanged={loadBookingPayments}
                onOpenInvoicing={() => {
                    setShowPaymentModal(false);
                    onClose?.();
                    navigate('/invoicing');
                }}
            />
        )}
        </>
    );
};

export default BookingForm;
