import React, { useState } from 'react';
import {
    format,
    startOfMonth,
    endOfMonth,
    startOfWeek,
    endOfWeek,
    eachDayOfInterval,
    isSameMonth,
    isSameDay,
    addMonths,
    subMonths,
    isWithinInterval,
    parseISO
} from 'date-fns';
import { es } from 'date-fns/locale'; // Spanish locale
import { ChevronLeft, ChevronRight, Lock, AlertTriangle, Loader2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import BlockActionModal from './BlockActionModal';

const CHANNEL_COLORS = {
    booking: '#003580', // Booking.com blue
    airbnb: '#FF5A5F',  // Airbnb red
    web: '#22c55e',     // Web green
    direct: '#94a3b8'    // Direct/Other gray
};

const Calendar = ({ bookings, onDateClick, onBookingClick }) => {
    const { houses, calendarBlocks, calendarBlocksLoading, calendarBlocksError } = useApp();
    const [currentDate, setCurrentDate] = useState(new Date());
    const [selectedDay, setSelectedDay] = useState(null);

    // Estado de la ventana contextual de bloqueo de fechas (Fase C6.1)
    const [blockModalState, setBlockModalState] = useState({
        isOpen: false,
        date: null,
        existingBlock: null,
        targetHouse: 'gredos'
    });

    const monthStart = startOfMonth(currentDate);
    const monthEnd = endOfMonth(monthStart);
    const startDate = startOfWeek(monthStart, { weekStartsOn: 1 }); // Comienza en Lunes
    const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
    const calendarDays = eachDayOfInterval({ start: startDate, end: endDate });

    const dateFormat = "d";
    const weekDays = [
        { long: 'Lunes', short: 'Lun' },
        { long: 'Martes', short: 'Mar' },
        { long: 'Miércoles', short: 'Mie' },
        { long: 'Jueves', short: 'Jue' },
        { long: 'Viernes', short: 'Vie' },
        { long: 'Sábado', short: 'Sab' },
        { long: 'Domingo', short: 'Dom' }
    ];

    const prevMonth = () => setCurrentDate(subMonths(currentDate, 1));
    const nextMonth = () => setCurrentDate(addMonths(currentDate, 1));

    const getBookingsForDay = (day) => {
        return (bookings || []).filter(b => {
            if (!b.checkIn || !b.checkOut) return false;
            const start = parseISO(b.checkIn);
            const end = parseISO(b.checkOut);

            return (isWithinInterval(day, { start, end }) || isSameDay(day, start)) && !isSameDay(day, end);
        }).map(booking => {
            const start = parseISO(booking.checkIn);
            const end = parseISO(booking.checkOut);
            const isStart = isSameDay(day, start);

            const lastNight = new Date(end);
            lastNight.setDate(lastNight.getDate() - 1);
            const isEnd = isSameDay(day, lastNight);

            return {
                ...booking,
                isStart,
                isEnd,
                isMiddle: !isStart && !isEnd
            };
        });
    };

    const getBlocksForDay = (day) => {
        return (calendarBlocks || []).filter(cb => {
            if (!cb.checkIn || !cb.checkOut) return false;
            const start = parseISO(cb.checkIn);
            const end = parseISO(cb.checkOut);

            return (isWithinInterval(day, { start, end }) || isSameDay(day, start)) && !isSameDay(day, end);
        }).map(block => {
            const start = parseISO(block.checkIn);
            const end = parseISO(block.checkOut);
            const isStart = isSameDay(day, start);

            const lastNight = new Date(end);
            lastNight.setDate(lastNight.getDate() - 1);
            const isEnd = isSameDay(day, lastNight);

            return {
                ...block,
                isStart,
                isEnd,
                isMiddle: !isStart && !isEnd
            };
        });
    };

    // FASE C6.4: Clic directo en reservas (garantiza cierre de modal de bloqueos para no solapar con BookingForm)
    const handleBookingItemClick = (booking, e) => {
        if (e) e.stopPropagation();
        setBlockModalState(prev => ({ ...prev, isOpen: false }));
        if (onBookingClick) {
            onBookingClick(booking);
        }
    };

    const handleCellClick = (dayItem, e) => {
        if (selectedDay && isSameDay(dayItem, selectedDay)) {
            setSelectedDay(null);
        } else {
            setSelectedDay(dayItem);
        }
        onDateClick(dayItem);

        // Si ambas casas tienen reserva activa en esta fecha, solo expandir la fecha para ver/pulsar las reservas
        const dayBookings = getBookingsForDay(dayItem);
        const gredosBooked = dayBookings.some(b => (b.house_id || b.houseId) === 'gredos');
        const vallesBooked = dayBookings.some(b => (b.house_id || b.houseId) === 'valles');

        if (gredosBooked && vallesBooked) {
            return;
        }

        // FASE C6.4: Abrir ventana contextual de bloqueos enfocando la casa libre
        setBlockModalState({
            isOpen: true,
            date: dayItem,
            existingBlock: null,
            targetHouse: gredosBooked ? 'valles' : 'gredos'
        });
    };

    const handleOpenBlockDetail = (block, e) => {
        if (e) e.stopPropagation();
        setBlockModalState({
            isOpen: true,
            date: null,
            existingBlock: block,
            targetHouse: block.house_id || block.houseId || 'gredos'
        });
    };

    const handleCloseBlockModal = () => {
        setBlockModalState(prev => ({ ...prev, isOpen: false }));
    };

    return (
        <div className="calendar-container" style={{
            backgroundColor: 'var(--color-surface)',
            borderRadius: 'var(--radius-lg)',
            boxShadow: 'var(--shadow-sm)',
            overflow: 'hidden',
            width: '100%'
        }}>
            {/* Header */}
            <div className="calendar-header" style={{
                padding: '0.75rem 1rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                backgroundColor: 'var(--color-primary)',
                color: 'white'
            }}>
                <button onClick={prevMonth} style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: '0.4rem' }}>
                    <ChevronLeft size={20} />
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <h2 style={{ fontSize: '1.1rem', fontFamily: 'var(--font-serif)', fontWeight: 800, letterSpacing: '0.02em', textTransform: 'capitalize', margin: 0, color: 'white' }}>
                        {format(currentDate, 'MMMM yyyy', { locale: es })}
                    </h2>
                    {calendarBlocksLoading && (
                        <Loader2 size={16} className="animate-spin" style={{ color: 'rgba(255, 255, 255, 0.7)' }} title="Sincronizando bloqueos..." />
                    )}
                </div>
                <button onClick={nextMonth} style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: '0.4rem' }}>
                    <ChevronRight size={20} />
                </button>
            </div>

            {/* Banner de error si la consulta de bloqueos no pudo verificarse */}
            {calendarBlocksError && (
                <div style={{
                    backgroundColor: '#fef2f2',
                    borderBottom: '1px solid #fecaca',
                    padding: '0.5rem 1rem',
                    fontSize: '0.75rem',
                    color: '#991b1b',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem'
                }}>
                    <AlertTriangle size={15} style={{ flexShrink: 0, color: '#dc2626' }} />
                    <span>
                        <strong>Aviso de disponibilidad:</strong> No se pudo sincronizar el estado de fechas bloqueadas. La disponibilidad no está verificada.
                    </span>
                </div>
            )}

            {/* Calendar Grid */}
            <div style={{ width: '100%', overflowX: 'auto' }}>
                <div className="calendar-grid-container" style={{
                    backgroundColor: 'var(--color-background)',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(7, 1fr)',
                    width: '100%'
                }}>
                    {weekDays.map((d) => (
                        <div key={d.long} style={{
                            padding: '0.5rem 0.1rem',
                            textAlign: 'center',
                            fontWeight: 700,
                            fontSize: '0.65rem',
                            color: 'var(--color-text-muted)',
                            borderBottom: '1px solid var(--color-border)',
                            backgroundColor: 'white'
                        }}>
                            <span className="day-label-desktop">{d.long}</span>
                            <span className="day-label-mobile">{d.short}</span>
                        </div>
                    ))}
                </div>

                <div className="calendar-grid-container" style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(7, 1fr)',
                    width: '100%'
                }}>
                    {calendarDays.map((dayItem) => {
                        const dayBookings = getBookingsForDay(dayItem);
                        const dayBlocks = getBlocksForDay(dayItem);
                        const hasItems = dayBookings.length > 0 || dayBlocks.length > 0;
                        const isOutside = !isSameMonth(dayItem, monthStart);
                        const isToday = isSameDay(dayItem, new Date());
                        const isSelected = selectedDay && isSameDay(dayItem, selectedDay);

                        return (
                            <div
                                key={dayItem.toISOString()}
                                className={`calendar-cell ${hasItems ? 'has-booking' : ''} ${isOutside ? 'outside-month' : ''} ${isSelected ? 'selected-day' : ''}`}
                                onClick={(e) => handleCellClick(dayItem, e)}
                                style={{ position: 'relative' }}
                            >
                                {/* Indicadores de canal (puntos) arriba a la izquierda */}
                                <div style={{
                                    position: 'absolute',
                                    top: '4px',
                                    left: '4px',
                                    display: 'flex',
                                    gap: '2px',
                                    zIndex: 5
                                }}>
                                    {['gredos', 'valles'].map(houseId => {
                                        const b = dayBookings.find(db => (db.house_id || db.houseId) === houseId);
                                        if (!b) return null;
                                        
                                        const channelId = b.channel_id || b.channelId || 'direct';
                                        const color = CHANNEL_COLORS[channelId] || CHANNEL_COLORS.direct;
                                        return (
                                            <div 
                                                key={houseId} 
                                                style={{
                                                    width: '6px',
                                                    height: '6px',
                                                    borderRadius: '50%',
                                                    backgroundColor: color,
                                                    boxShadow: '0 0 1px rgba(0,0,0,0.2)'
                                                }}
                                                title={`${houseId === 'gredos' ? 'Gredos' : 'Valles'}: ${channelId}`}
                                            />
                                        );
                                    })}
                                </div>

                                <div className="calendar-cell-day" style={{
                                    color: isToday ? 'var(--color-primary)' : 'inherit',
                                    fontWeight: isToday ? 'bold' : 'normal',
                                    backgroundColor: isToday ? 'rgba(30, 58, 36, 0.1)' : 'transparent',
                                    borderRadius: '50%',
                                    width: '18px',
                                    height: '18px',
                                    fontSize: '0.7rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    marginLeft: 'auto'
                                }}>
                                    {format(dayItem, dateFormat)}
                                </div>

                                {hasItems && (
                                    <div style={{
                                        flex: 1,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: isSelected ? 'flex-start' : 'center',
                                        gap: '4px',
                                        padding: isSelected ? '4px 0' : '1px 0',
                                        width: '100%',
                                        marginTop: 'auto',
                                        minHeight: isSelected ? 'auto' : '18px',
                                        position: 'relative'
                                    }}>
                                        {isSelected ? (
                                            <>
                                                {dayBookings.map(booking => {
                                                    const house = houses.find(h => h.id === (booking.house_id || booking.houseId));
                                                    const color = house?.color === 'secondary' ? 'var(--color-secondary)' : 'var(--color-primary)';

                                                    return (
                                                        <div
                                                            key={booking.id}
                                                            className="calendar-guest-name"
                                                            style={{
                                                                backgroundColor: color,
                                                                margin: '0 4px',
                                                                borderRadius: '4px',
                                                                position: 'relative',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'center',
                                                                cursor: 'pointer'
                                                            }}
                                                            title={`${house?.name} - ${booking.guestName}`}
                                                            onClick={(e) => handleBookingItemClick(booking, e)}
                                                        >
                                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                {booking.guestName}
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                                {dayBlocks.map(block => {
                                                    const house = houses.find(h => h.id === (block.house_id || block.houseId));
                                                    const houseLabel = house?.name || (block.houseId === 'gredos' ? 'Gredos' : 'Valles');

                                                    return (
                                                        <div
                                                            key={`block-detail-${block.id}`}
                                                            className="calendar-guest-name"
                                                            style={{
                                                                backgroundColor: '#64748b',
                                                                margin: '0 4px',
                                                                borderRadius: '4px',
                                                                position: 'relative',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'center',
                                                                gap: '4px',
                                                                cursor: 'pointer'
                                                            }}
                                                            title={`Bloqueado: ${houseLabel} (Click para gestionar)`}
                                                            onClick={(e) => handleOpenBlockDetail(block, e)}
                                                        >
                                                            <Lock size={10} color="white" />
                                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                Bloqueado: {houseLabel}
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </>
                                        ) : (
                                            ['gredos', 'valles'].map(houseId => {
                                                const laneBookings = dayBookings.filter(b => (b.house_id || b.houseId) === houseId);
                                                const laneBlocks = dayBlocks.filter(b => (b.house_id || b.houseId) === houseId);

                                                if (laneBookings.length === 0 && laneBlocks.length === 0) {
                                                    return <div key={houseId} style={{ height: '8px' }} />;
                                                }

                                                // Si hay reserva, tiene prioridad de dibujo (o coincidencia)
                                                if (laneBookings.length > 0) {
                                                    const booking = laneBookings[0];
                                                    const house = houses.find(h => h.id === houseId);
                                                    const color = house?.color === 'secondary' ? 'var(--color-secondary)' : 'var(--color-primary)';

                                                    return (
                                                        <div
                                                            key={booking.id}
                                                            className="calendar-booking-bar"
                                                            style={{
                                                                backgroundColor: color,
                                                                height: '8px',
                                                                width: '100%',
                                                                marginLeft: booking.isStart ? '15%' : '0',
                                                                marginRight: booking.isEnd ? '15%' : '0',
                                                                borderTopLeftRadius: booking.isStart ? '10px' : '0',
                                                                borderBottomLeftRadius: booking.isStart ? '10px' : '0',
                                                                borderTopRightRadius: booking.isEnd ? '10px' : '0',
                                                                borderBottomRightRadius: booking.isEnd ? '10px' : '0',
                                                                opacity: 0.9,
                                                                boxShadow: '0 1px 2px rgba(0,0,0,0.1)',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'center',
                                                                overflow: 'hidden',
                                                                position: 'relative',
                                                                cursor: 'pointer'
                                                            }}
                                                            title={booking.guestName}
                                                            onClick={(e) => handleBookingItemClick(booking, e)}
                                                        />
                                                    );
                                                }

                                                // Si hay bloqueo en este carril
                                                const block = laneBlocks[0];
                                                return (
                                                    <div
                                                        key={`block-bar-${block.id}`}
                                                        className="calendar-booking-bar"
                                                        style={{
                                                            backgroundColor: '#64748b',
                                                            height: '8px',
                                                            width: '100%',
                                                            marginLeft: block.isStart ? '15%' : '0',
                                                            marginRight: block.isEnd ? '15%' : '0',
                                                            borderTopLeftRadius: block.isStart ? '10px' : '0',
                                                            borderBottomLeftRadius: block.isStart ? '10px' : '0',
                                                            borderTopRightRadius: block.isEnd ? '10px' : '0',
                                                            borderBottomRightRadius: block.isEnd ? '10px' : '0',
                                                            opacity: 0.85,
                                                            boxShadow: '0 1px 2px rgba(0,0,0,0.1)',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            overflow: 'hidden',
                                                            position: 'relative',
                                                            cursor: 'pointer'
                                                        }}
                                                        title={`Fecha bloqueada (${houseId === 'gredos' ? 'Gredos' : 'Valles'} - Click para gestionar)`}
                                                        onClick={(e) => handleOpenBlockDetail(block, e)}
                                                    >
                                                        <Lock size={7} color="white" strokeWidth={2.5} />
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Ventana Contextual para Bloquear / Desbloquear Fechas (Fase C6.1 / C6.4) */}
            <BlockActionModal
                isOpen={blockModalState.isOpen}
                onClose={handleCloseBlockModal}
                date={blockModalState.date}
                existingBlock={blockModalState.existingBlock}
                targetHouse={blockModalState.targetHouse}
                bookings={bookings}
                calendarBlocks={calendarBlocks}
                onBookingClick={onBookingClick}
            />
        </div>
    );
};

export default Calendar;
