import React, { useState, useEffect, useMemo } from 'react';
import { format, addDays, parseISO, startOfDay, differenceInCalendarDays } from 'date-fns';
import { es } from 'date-fns/locale';
import { Lock, X, Trash2, Calendar as CalendarIcon, AlertTriangle, CheckCircle, Info, ExternalLink, Loader2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';

// Formateo visual estricto en DD-MM-AAAA (ej. 02-10-2026)
const formatDisplayDate = (dateVal) => {
    if (!dateVal) return '';
    try {
        if (typeof dateVal === 'string') {
            const clean = dateVal.split('T')[0];
            const parts = clean.split('-');
            if (parts.length === 3) {
                const [year, month, day] = parts;
                return `${day.padStart(2, '0')}-${month.padStart(2, '0')}-${year}`;
            }
            return format(parseISO(dateVal), 'dd-MM-yyyy');
        }
        return format(dateVal, 'dd-MM-yyyy');
    } catch {
        return String(dateVal);
    }
};

const BlockActionModal = ({
    isOpen,
    onClose,
    date,
    existingBlock = null,
    targetHouse = 'gredos',
    bookings = [],
    calendarBlocks = [],
    onBookingClick = null,
    onBlockCreated = null,
    onBlockDeleted = null
}) => {
    const appContext = useApp ? useApp() : {};
    const addCalendarBlock = onBlockCreated || appContext?.addCalendarBlock;
    const deleteCalendarBlock = onBlockDeleted || appContext?.deleteCalendarBlock;
    const [isSubmitting, setIsSubmitting] = useState(false);
    // Fecha de referencia activa
    const activeDate = useMemo(() => {
        if (existingBlock) {
            const raw = existingBlock.check_in || existingBlock.checkIn;
            if (raw) return parseISO(raw);
        }
        return date || new Date();
    }, [date, existingBlock]);

    // Evaluación del estado de una casa para la fecha seleccionada
    const getHouseState = (houseId, targetDate) => {
        if (!targetDate) return { status: 'free', booking: null, block: null };
        const dayStart = startOfDay(targetDate);

        // 1. Comprobar si hay reserva activa en [checkIn, checkOut)
        const activeBooking = (bookings || []).find(b => {
            if (b.status === 'cancelled') return false;
            if ((b.house_id || b.houseId) !== houseId) return false;
            const start = startOfDay(parseISO(b.checkIn || b.check_in));
            const end = startOfDay(parseISO(b.checkOut || b.check_out));
            return dayStart >= start && dayStart < end;
        });

        if (activeBooking) {
            return { status: 'booked', booking: activeBooking, block: null };
        }

        // 2. Comprobar si hay bloqueo activo en [checkIn, checkOut)
        const activeBlock = (calendarBlocks || []).find(b => {
            if ((b.house_id || b.houseId) !== houseId) return false;
            const start = startOfDay(parseISO(b.check_in || b.checkIn));
            const end = startOfDay(parseISO(b.check_out || b.checkOut));
            return dayStart >= start && dayStart < end;
        });

        if (activeBlock) {
            return { status: 'blocked', booking: null, block: activeBlock };
        }

        return { status: 'free', booking: null, block: null };
    };

    const gredosState = useMemo(() => getHouseState('gredos', activeDate), [activeDate, bookings, calendarBlocks]);
    const vallesState = useMemo(() => getHouseState('valles', activeDate), [activeDate, bookings, calendarBlocks]);

    const [selectedHouse, setSelectedHouse] = useState('gredos');
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [reason, setReason] = useState('');
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [actionFeedback, setActionFeedback] = useState(null);

    // Inicialización al abrir el modal o cambiar fecha/bloqueo
    useEffect(() => {
        if (!isOpen) {
            setShowDeleteConfirm(false);
            setActionFeedback(null);
            setIsSubmitting(false);
            return;
        }

        let initialHouse = targetHouse || 'gredos';
        if (existingBlock) {
            initialHouse = existingBlock.house_id || existingBlock.houseId || 'gredos';
        } else {
            // Si la casa objetivo está reservada pero la otra está libre, priorizar la libre
            const gState = getHouseState('gredos', activeDate);
            const vState = getHouseState('valles', activeDate);
            if (targetHouse === 'gredos' && gState.status === 'booked' && vState.status === 'free') {
                initialHouse = 'valles';
            } else if (targetHouse === 'valles' && vState.status === 'booked' && gState.status === 'free') {
                initialHouse = 'gredos';
            }
        }

        setSelectedHouse(initialHouse);
        initHouseDates(initialHouse, activeDate, existingBlock);
        setShowDeleteConfirm(false);
        setActionFeedback(null);
    }, [isOpen, date, existingBlock, targetHouse, activeDate]);

    const initHouseDates = (houseId, baseDate, explicitBlock) => {
        const state = houseId === 'gredos' ? gredosState : vallesState;
        const block = explicitBlock && (explicitBlock.house_id || explicitBlock.houseId) === houseId
            ? explicitBlock
            : state.block;

        if (state.status === 'blocked' && block) {
            setStartDate(block.check_in || block.checkIn || '');
            setEndDate(block.check_out || block.checkOut || '');
        } else {
            const startStr = format(baseDate, 'yyyy-MM-dd');
            const nextDayStr = format(addDays(baseDate, 1), 'yyyy-MM-dd');
            setStartDate(startStr);
            setEndDate(nextDayStr);
        }
    };

    const handleHouseChange = (houseId) => {
        setSelectedHouse(houseId);
        setShowDeleteConfirm(false);
        setActionFeedback(null);
        initHouseDates(houseId, activeDate, existingBlock);
    };

    if (!isOpen) return null;

    const currentHouseState = selectedHouse === 'gredos' ? gredosState : vallesState;
    const currentBlock = existingBlock && (existingBlock.house_id || existingBlock.houseId) === selectedHouse
        ? existingBlock
        : currentHouseState.block;

    const houseLabel = selectedHouse === 'gredos' ? 'La Libélula de Gredos' : 'La Libélula de Valles';
    const otherHouseId = selectedHouse === 'gredos' ? 'valles' : 'gredos';
    const otherHouseLabel = selectedHouse === 'gredos' ? 'La Libélula de Valles' : 'La Libélula de Gredos';

    // Detección de conflicto con reservas en el rango para la casa seleccionada (al bloquear)
    const hasBookingConflict = () => {
        if (!startDate || !endDate || currentHouseState.status !== 'free') return false;
        const start = parseISO(startDate);
        const end = parseISO(endDate);
        if (isNaN(start.getTime()) || isNaN(end.getTime()) || start >= end) return false;

        return (bookings || []).some(b => {
            if (b.status === 'cancelled') return false;
            if ((b.house_id || b.houseId) !== selectedHouse) return false;
            const bStart = parseISO(b.checkIn || b.check_in);
            const bEnd = parseISO(b.checkOut || b.check_out);
            return start < bEnd && end > bStart;
        });
    };

    // Detección de conflicto con otros bloqueos existentes en el rango (al bloquear)
    const hasBlockConflict = () => {
        if (!startDate || !endDate || currentHouseState.status !== 'free') return false;
        const start = parseISO(startDate);
        const end = parseISO(endDate);
        if (isNaN(start.getTime()) || isNaN(end.getTime()) || start >= end) return false;

        return (calendarBlocks || []).some(b => {
            if ((b.house_id || b.houseId) !== selectedHouse) return false;
            const bStart = parseISO(b.check_in || b.checkIn);
            const bEnd = parseISO(b.check_out || b.checkOut);
            return start < bEnd && end > bStart;
        });
    };

    const bookingConflict = hasBookingConflict();
    const blockConflict = hasBlockConflict();
    const isRangeInvalid = !startDate || !endDate || startDate >= endDate;

    const handleCreateBlock = async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (isSubmitting || bookingConflict || blockConflict || isRangeInvalid) return;

        setIsSubmitting(true);
        setActionFeedback(null);

        try {
            if (typeof addCalendarBlock !== 'function') {
                throw new Error('Función de registro de bloqueos no disponible.');
            }

            await addCalendarBlock({
                house_id: selectedHouse,
                check_in: startDate,
                check_out: endDate,
                reason: reason ? reason.trim() : ''
            });

            setActionFeedback({
                type: 'success',
                message: `Fechas bloqueadas con éxito para ${houseLabel} del ${formatDisplayDate(startDate)} al ${formatDisplayDate(endDate)}.`
            });

            setTimeout(() => {
                if (typeof onClose === 'function') onClose();
            }, 800);
        } catch (err) {
            setActionFeedback({
                type: 'error',
                message: err?.message || 'Error al registrar el bloqueo en base de datos.'
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDeleteBlock = async () => {
        if (isSubmitting) return;

        const blockId = currentBlock?.id;
        if (!blockId) {
            setActionFeedback({
                type: 'error',
                message: 'No se pudo identificar el identificador (UUID) del bloqueo para eliminarlo.'
            });
            setShowDeleteConfirm(false);
            return;
        }

        setIsSubmitting(true);
        setActionFeedback(null);

        try {
            if (typeof deleteCalendarBlock !== 'function') {
                throw new Error('Función de eliminación de bloqueos no disponible.');
            }

            await deleteCalendarBlock(blockId);

            setActionFeedback({
                type: 'success',
                message: `Bloqueo eliminado correctamente para ${houseLabel}.`
            });

            setTimeout(() => {
                setShowDeleteConfirm(false);
                if (typeof onClose === 'function') onClose();
            }, 800);
        } catch (err) {
            setActionFeedback({
                type: 'error',
                message: err?.message || 'Error al eliminar el bloqueo en base de datos.'
            });
            setShowDeleteConfirm(false);
        } finally {
            setIsSubmitting(false);
        }
    };

    const renderStatusBadge = (state) => {
        if (state.status === 'free') {
            return (
                <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: '#ecfdf5',
                    color: '#065f46',
                    fontSize: '0.74rem',
                    fontWeight: 700
                }}>
                    <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10b981' }} />
                    Libre
                </span>
            );
        }
        if (state.status === 'blocked') {
            return (
                <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: '#f1f5f9',
                    color: '#475569',
                    fontSize: '0.74rem',
                    fontWeight: 700
                }}>
                    <Lock size={11} color="#64748b" />
                    Bloqueada
                </span>
            );
        }
        return (
            <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '2px 8px',
                borderRadius: '12px',
                backgroundColor: '#fffbeb',
                color: '#b45309',
                fontSize: '0.74rem',
                fontWeight: 700
            }}>
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#f59e0b' }} />
                Reservada
            </span>
        );
    };

    // Cálculo de noches para bloqueos existentes
    const calculateNights = (startStr, endStr) => {
        if (!startStr || !endStr) return null;
        try {
            const start = parseISO(startStr);
            const end = parseISO(endStr);
            const nights = differenceInCalendarDays(end, start);
            return nights > 0 ? nights : null;
        } catch {
            return null;
        }
    };

    const blockNights = currentBlock
        ? calculateNights(currentBlock.check_in || currentBlock.checkIn, currentBlock.check_out || currentBlock.checkOut)
        : calculateNights(startDate, endDate);

    return (
        <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            backdropFilter: 'blur(3px)',
            padding: '1rem'
        }}
        onClick={onClose}
        >
            <div
                style={{
                    backgroundColor: 'white',
                    borderRadius: '16px',
                    padding: '1.75rem',
                    width: '100%',
                    maxWidth: '470px',
                    boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
                    position: 'relative'
                }}
                onClick={(e) => e.stopPropagation()}
            >
                {/* Botón cerrar */}
                <button
                    type="button"
                    onClick={onClose}
                    style={{
                        position: 'absolute',
                        top: '16px',
                        right: '16px',
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        color: '#64748b',
                        padding: '4px'
                    }}
                    title="Cerrar ventana"
                >
                    <X size={20} />
                </button>

                {/* Cabecera */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.25rem' }}>
                    <div style={{
                        width: '42px',
                        height: '42px',
                        borderRadius: '10px',
                        backgroundColor: '#f1f5f9',
                        color: '#334155',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                    }}>
                        <Lock size={20} />
                    </div>
                    <div>
                        <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                            Gestión de Bloqueo de Fechas
                        </h3>
                        <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: '#64748b' }}>
                            {format(activeDate, "EEEE, d 'de' MMMM 'de' yyyy", { locale: es })} ({formatDisplayDate(activeDate)})
                        </p>
                    </div>
                </div>

                {/* Selector y Estado Individual de Ambas Casas */}
                <div style={{ marginBottom: '1.25rem' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: '0.45rem' }}>
                        Estado de las casas para esta fecha:
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                        {/* Tarjeta Gredos */}
                        <button
                            type="button"
                            onClick={() => handleHouseChange('gredos')}
                            style={{
                                padding: '0.75rem',
                                borderRadius: '10px',
                                border: selectedHouse === 'gredos' ? '2px solid #1e3a24' : '1px solid #cbd5e1',
                                backgroundColor: selectedHouse === 'gredos' ? 'rgba(30, 58, 36, 0.05)' : '#ffffff',
                                cursor: 'pointer',
                                textAlign: 'left',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.35rem',
                                boxShadow: selectedHouse === 'gredos' ? '0 0 0 1px #1e3a24' : 'none',
                                transition: 'all 0.15s ease'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a24' }}>Gredos</span>
                                {renderStatusBadge(gredosState)}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                                {gredosState.status === 'free' ? 'Disponible para bloquear' : gredosState.status === 'blocked' ? 'Bloqueo administrativo' : 'Huésped alojado'}
                            </div>
                        </button>

                        {/* Tarjeta Valles */}
                        <button
                            type="button"
                            onClick={() => handleHouseChange('valles')}
                            style={{
                                padding: '0.75rem',
                                borderRadius: '10px',
                                border: selectedHouse === 'valles' ? '2px solid #b45309' : '1px solid #cbd5e1',
                                backgroundColor: selectedHouse === 'valles' ? 'rgba(180, 83, 9, 0.05)' : '#ffffff',
                                cursor: 'pointer',
                                textAlign: 'left',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.35rem',
                                boxShadow: selectedHouse === 'valles' ? '0 0 0 1px #b45309' : 'none',
                                transition: 'all 0.15s ease'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: '#b45309' }}>Valles</span>
                                {renderStatusBadge(vallesState)}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                                {vallesState.status === 'free' ? 'Disponible para bloquear' : vallesState.status === 'blocked' ? 'Bloqueo administrativo' : 'Huésped alojado'}
                            </div>
                        </button>
                    </div>
                </div>

                {/* Feedback de acciones */}
                {actionFeedback && (
                    <div style={{
                        padding: '0.75rem 0.9rem',
                        borderRadius: '8px',
                        backgroundColor: actionFeedback.type === 'error' ? '#fef2f2' : actionFeedback.type === 'success' ? '#ecfdf5' : '#eff6ff',
                        border: `1px solid ${actionFeedback.type === 'error' ? '#fecaca' : actionFeedback.type === 'success' ? '#a7f3d0' : '#bfdbfe'}`,
                        color: actionFeedback.type === 'error' ? '#991b1b' : actionFeedback.type === 'success' ? '#065f46' : '#1e40af',
                        fontSize: '0.82rem',
                        marginBottom: '1rem',
                        lineHeight: 1.45,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem'
                    }}>
                        {actionFeedback.type === 'error' ? (
                            <AlertTriangle size={16} style={{ flexShrink: 0, color: '#dc2626' }} />
                        ) : actionFeedback.type === 'success' ? (
                            <CheckCircle size={16} style={{ flexShrink: 0, color: '#16a34a' }} />
                        ) : (
                            <Info size={16} style={{ flexShrink: 0, color: '#2563eb' }} />
                        )}
                        <span>{actionFeedback.message}</span>
                    </div>
                )}

                {/* CASO A: Casa BLOQUEADA -> Ver detalle y Quitar Bloqueo */}
                {currentHouseState.status === 'blocked' && (
                    <div>
                        {showDeleteConfirm ? (
                            /* Diálogo de Confirmación para Quitar Bloqueo */
                            <div style={{
                                padding: '1rem',
                                borderRadius: '10px',
                                backgroundColor: '#fef2f2',
                                border: '1px solid #fecaca',
                                marginBottom: '1rem'
                            }}>
                                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                                    <AlertTriangle size={18} style={{ color: '#dc2626', flexShrink: 0, marginTop: '2px' }} />
                                    <div style={{ fontSize: '0.85rem', color: '#991b1b', lineHeight: 1.45 }}>
                                        ¿Confirmas que deseas eliminar el bloqueo completo de <strong>{houseLabel}</strong> del <strong>{formatDisplayDate(currentBlock?.check_in || currentBlock?.checkIn || startDate)}</strong> al <strong>{formatDisplayDate(currentBlock?.check_out || currentBlock?.checkOut || endDate)}</strong>?
                                        <div style={{ marginTop: '0.35rem', fontSize: '0.78rem', color: '#7f1d1d' }}>
                                            Esta acción liberará el período completo en el calendario.
                                        </div>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                                    <button
                                        type="button"
                                        onClick={() => setShowDeleteConfirm(false)}
                                        style={{
                                            padding: '0.45rem 0.9rem',
                                            borderRadius: '6px',
                                            border: '1px solid #cbd5e1',
                                            backgroundColor: 'white',
                                            fontSize: '0.82rem',
                                            fontWeight: 600,
                                            cursor: 'pointer'
                                        }}
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isSubmitting}
                                        onClick={handleDeleteBlock}
                                        style={{
                                            padding: '0.45rem 0.9rem',
                                            borderRadius: '6px',
                                            border: 'none',
                                            backgroundColor: '#dc2626',
                                            color: 'white',
                                            fontSize: '0.82rem',
                                            fontWeight: 700,
                                            cursor: isSubmitting ? 'not-allowed' : 'pointer',
                                            opacity: isSubmitting ? 0.75 : 1,
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.4rem'
                                        }}
                                    >
                                        {isSubmitting ? (
                                            <>
                                                <Loader2 className="animate-spin" size={14} />
                                                <span>Eliminando...</span>
                                            </>
                                        ) : (
                                            'Sí, quitar bloqueo'
                                        )}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                <div style={{
                                    backgroundColor: '#f8fafc',
                                    borderRadius: '10px',
                                    padding: '1rem',
                                    border: '1px solid #e2e8f0',
                                    fontSize: '0.86rem'
                                }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                                        <span style={{ color: '#64748b' }}>Alojamiento:</span>
                                        <strong style={{ color: selectedHouse === 'gredos' ? '#1e3a24' : '#b45309' }}>
                                            {houseLabel}
                                        </strong>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                                        <span style={{ color: '#64748b' }}>Fecha inicio (entrada):</span>
                                        <strong>{formatDisplayDate(currentBlock?.check_in || currentBlock?.checkIn || startDate)}</strong>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                                        <span style={{ color: '#64748b' }}>Fecha fin (salida):</span>
                                        <strong>{formatDisplayDate(currentBlock?.check_out || currentBlock?.checkOut || endDate)}</strong>
                                    </div>
                                    {(currentBlock?.reason || currentBlock?.motivo) && (
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                                            <span style={{ color: '#64748b' }}>Motivo:</span>
                                            <strong style={{ color: '#334155' }}>{currentBlock.reason || currentBlock.motivo}</strong>
                                        </div>
                                    )}
                                    {blockNights && (
                                        <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '0.4rem', borderTop: '1px dashed #cbd5e1' }}>
                                            <span style={{ color: '#64748b' }}>Duración del bloqueo:</span>
                                            <span style={{ fontWeight: 700, color: '#334155' }}>
                                                {blockNights} {blockNights === 1 ? 'noche' : 'noches'}
                                            </span>
                                        </div>
                                    )}
                                </div>

                                <div style={{ display: 'flex', gap: '0.75rem' }}>
                                    <button
                                        type="button"
                                        onClick={() => setShowDeleteConfirm(true)}
                                        style={{
                                            flex: 1,
                                            padding: '0.65rem 1rem',
                                            backgroundColor: '#dc2626',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '8px',
                                            fontWeight: 700,
                                            fontSize: '0.88rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '0.5rem',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        <Trash2 size={16} />
                                        Quitar bloqueo
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onClose}
                                        style={{
                                            padding: '0.65rem 1rem',
                                            backgroundColor: '#f1f5f9',
                                            color: '#334155',
                                            border: '1px solid #cbd5e1',
                                            borderRadius: '8px',
                                            fontWeight: 600,
                                            fontSize: '0.88rem',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        Cerrar
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* CASO B: Casa RESERVADA -> Mensaje informativo y acceso directo a la ficha de reserva */}
                {currentHouseState.status === 'booked' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        <div style={{
                            backgroundColor: '#fffbeb',
                            borderRadius: '10px',
                            padding: '1.1rem',
                            border: '1px solid #fde68a',
                            fontSize: '0.86rem'
                        }}>
                            <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start' }}>
                                <Info size={18} style={{ color: '#b45309', flexShrink: 0, marginTop: '2px' }} />
                                <div style={{ width: '100%' }}>
                                    <div style={{ fontWeight: 800, color: '#92400e', marginBottom: '0.35rem' }}>
                                        {houseLabel} está Reservada
                                    </div>
                                    <div style={{ color: '#78350f', lineHeight: 1.45, fontSize: '0.82rem' }}>
                                        {currentHouseState.booking?.guestName ? (
                                            <>
                                                Reserva a nombre de <strong>{currentHouseState.booking.guestName}</strong> del <strong>{formatDisplayDate(currentHouseState.booking.checkIn || currentHouseState.booking.check_in)}</strong> al <strong>{formatDisplayDate(currentHouseState.booking.checkOut || currentHouseState.booking.check_out)}</strong>.
                                            </>
                                        ) : (
                                            <>Esta casa cuenta con una reserva confirmada en la fecha seleccionada.</>
                                        )}
                                        <div style={{ marginTop: '0.35rem' }}>
                                            <strong>No es posible aplicar bloqueos sobre reservas existentes.</strong>
                                        </div>
                                    </div>

                                    {/* Botón directo para abrir la ficha de reserva real sin interferencias */}
                                    {currentHouseState.booking && onBookingClick && (
                                        <div style={{ marginTop: '0.75rem' }}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const b = currentHouseState.booking;
                                                    onClose();
                                                    onBookingClick(b);
                                                }}
                                                style={{
                                                    padding: '0.45rem 0.85rem',
                                                    borderRadius: '6px',
                                                    backgroundColor: '#b45309',
                                                    color: 'white',
                                                    border: 'none',
                                                    fontWeight: 700,
                                                    fontSize: '0.8rem',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '0.4rem',
                                                    boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
                                                }}
                                            >
                                                <ExternalLink size={14} />
                                                Ver / Editar Ficha de Reserva
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div style={{ display: 'flex', gap: '0.75rem' }}>
                            <button
                                type="button"
                                onClick={() => handleHouseChange(otherHouseId)}
                                style={{
                                    flex: 1,
                                    padding: '0.65rem 1rem',
                                    backgroundColor: '#f1f5f9',
                                    color: '#1e293b',
                                    border: '1px solid #cbd5e1',
                                    borderRadius: '8px',
                                    fontWeight: 700,
                                    fontSize: '0.86rem',
                                    cursor: 'pointer'
                                }}
                            >
                                Cambiar a {otherHouseLabel}
                            </button>
                            <button
                                type="button"
                                onClick={onClose}
                                style={{
                                    padding: '0.65rem 1rem',
                                    backgroundColor: '#f8fafc',
                                    color: '#64748b',
                                    border: '1px solid #e2e8f0',
                                    borderRadius: '8px',
                                    fontWeight: 600,
                                    fontSize: '0.86rem',
                                    cursor: 'pointer'
                                }}
                            >
                                Cerrar
                            </button>
                        </div>
                    </div>
                )}

                {/* CASO C: Casa LIBRE -> Formulario para Bloquear Fechas */}
                {currentHouseState.status === 'free' && (
                    <form onSubmit={handleCreateBlock} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
                            Configura el rango de fechas para inhabilitar {houseLabel}:
                        </div>

                        {/* Rango de Fechas con formato DD-MM-AAAA explícito y funcional */}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                            <div>
                                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '0.35rem' }}>
                                    <span>Entrada (inicio)</span>
                                    <span style={{ color: '#1e3a24', fontWeight: 600, fontSize: '0.78rem' }}>
                                        {formatDisplayDate(startDate)}
                                    </span>
                                </label>
                                <input
                                    type="date"
                                    value={startDate}
                                    onChange={(e) => setStartDate(e.target.value)}
                                    required
                                    style={{
                                        width: '100%',
                                        padding: '0.55rem',
                                        borderRadius: '8px',
                                        border: '1px solid #cbd5e1',
                                        fontSize: '0.85rem',
                                        boxSizing: 'border-box'
                                    }}
                                />
                            </div>
                            <div>
                                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '0.35rem' }}>
                                    <span>Salida (fin)</span>
                                    <span style={{ color: '#1e3a24', fontWeight: 600, fontSize: '0.78rem' }}>
                                        {formatDisplayDate(endDate)}
                                    </span>
                                </label>
                                <input
                                    type="date"
                                    value={endDate}
                                    min={startDate || undefined}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    required
                                    style={{
                                        width: '100%',
                                        padding: '0.55rem',
                                        borderRadius: '8px',
                                        border: '1px solid #cbd5e1',
                                        fontSize: '0.85rem',
                                        boxSizing: 'border-box'
                                    }}
                                />
                            </div>
                        </div>

                        {/* Duración calculada en formato DD-MM-AAAA */}
                        {blockNights && !isRangeInvalid && (
                            <div style={{ fontSize: '0.78rem', color: '#475569', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                <CalendarIcon size={14} color="#64748b" />
                                <span>
                                    Se bloquearán <strong>{blockNights} {blockNights === 1 ? 'noche' : 'noches'}</strong> en {houseLabel} (del {formatDisplayDate(startDate)} al {formatDisplayDate(endDate)}).
                                </span>
                            </div>
                        )}

                        {/* Campo de Motivo */}
                        <div>
                            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '0.35rem' }}>
                                Motivo del bloqueo (opcional)
                            </label>
                            <input
                                type="text"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="Bloqueo manual"
                                disabled={isSubmitting}
                                style={{
                                    width: '100%',
                                    padding: '0.55rem',
                                    borderRadius: '8px',
                                    border: '1px solid #cbd5e1',
                                    fontSize: '0.85rem',
                                    boxSizing: 'border-box'
                                }}
                            />
                        </div>

                        {/* Alerta de Conflicto si coincide con reserva en el rango */}
                        {bookingConflict && (
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.5rem',
                                padding: '0.6rem 0.75rem',
                                borderRadius: '8px',
                                backgroundColor: '#fef2f2',
                                color: '#991b1b',
                                fontSize: '0.8rem'
                            }}>
                                <AlertTriangle size={15} style={{ flexShrink: 0, color: '#dc2626' }} />
                                <span>Existe una reserva de cliente en este rango de fechas para esta casa.</span>
                            </div>
                        )}

                        {/* Alerta de Solapamiento si coincide con otro bloqueo */}
                        {blockConflict && (
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.5rem',
                                padding: '0.6rem 0.75rem',
                                borderRadius: '8px',
                                backgroundColor: '#fffbeb',
                                color: '#92400e',
                                fontSize: '0.8rem'
                            }}>
                                <AlertTriangle size={15} style={{ flexShrink: 0, color: '#f59e0b' }} />
                                <span>El rango seleccionado ya contiene fechas bloqueadas para esta casa.</span>
                            </div>
                        )}

                        <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.35rem' }}>
                            <button
                                type="submit"
                                disabled={isSubmitting || bookingConflict || blockConflict || isRangeInvalid}
                                style={{
                                    flex: 1,
                                    padding: '0.65rem 1rem',
                                    backgroundColor: (isSubmitting || bookingConflict || blockConflict || isRangeInvalid) ? '#94a3b8' : (selectedHouse === 'gredos' ? '#1e3a24' : '#b45309'),
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '8px',
                                    fontWeight: 700,
                                    fontSize: '0.88rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '0.5rem',
                                    cursor: (isSubmitting || bookingConflict || blockConflict || isRangeInvalid) ? 'not-allowed' : 'pointer',
                                    opacity: isSubmitting ? 0.8 : 1,
                                    transition: 'background-color 0.15s ease'
                                }}
                            >
                                {isSubmitting ? (
                                    <>
                                        <Loader2 className="animate-spin" size={16} />
                                        <span>Guardando bloqueo...</span>
                                    </>
                                ) : (
                                    <>
                                        <Lock size={16} />
                                        <span>Bloquear fechas</span>
                                    </>
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={onClose}
                                style={{
                                    padding: '0.65rem 1rem',
                                    backgroundColor: '#f1f5f9',
                                    color: '#334155',
                                    border: '1px solid #cbd5e1',
                                    borderRadius: '8px',
                                    fontWeight: 600,
                                    fontSize: '0.88rem',
                                    cursor: 'pointer'
                                }}
                            >
                                Cancelar
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
};

export default BlockActionModal;
