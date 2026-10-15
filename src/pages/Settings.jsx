import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { Save, AlertTriangle, X, ChevronLeft, ChevronRight, Ban, Euro, Clock, Calendar, ChevronDown, ChevronUp, Plus, Edit2, Trash2, ShieldCheck, Loader2, Sparkles, Lock, Tag } from 'lucide-react';
import AdminAuthModal from '../components/auth/AdminAuthModal';
import { resolveEffectiveRate } from '../utils/pricingResolver';
import { calculateStayPricing } from '../utils/stayPricing';
import { supabase } from '../lib/supabase';

const Settings = () => {
    const {
        bookings,
        loading,
        calendarSettings,
        updateCalendarSetting,
        updateBulkCalendarSettings,
        updateHouseSettings,
        deleteBulkCalendarSettings,
        deleteCalendarSetting,
        pricingSeasons,
        createPricingSeason,
        updatePricingSeason,
        deletePricingSeason,
        pricingSpecialPeriods,
        createPricingSpecialPeriod,
        updatePricingSpecialPeriod,
        deletePricingSpecialPeriod,
        houses
    } = useApp();
    const [selectedHouse, setSelectedHouse] = useState('gredos');
    const [currentMonth, setCurrentMonth] = useState(new Date());
    const [selectedDate, setSelectedDate] = useState(null);
    const [price, setPrice] = useState('');
    const [minStay, setMinStay] = useState('2');
    const [isBlocked, setIsBlocked] = useState(false);
    const [saving, setSaving] = useState(false);

    // Simulador de presupuestos · Solo consulta (FASE P5-F)
    const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);

    // P7-C8B — Estados independientes de desplegado/cerrado por sección
    const [isConfigRatesOpen, setIsConfigRatesOpen] = useState(false);
    const [isBaseSeasonsOpen, setIsBaseSeasonsOpen] = useState(false);
    const [isSpecialPeriodsOpen, setIsSpecialPeriodsOpen] = useState(false);
    const [isPackageSupplementsOpen, setIsPackageSupplementsOpen] = useState(false);
    const [isMasterRatesOpen, setIsMasterRatesOpen] = useState(false);
    // FASE P7-E5A.5A — Conexión Real de Suplementos con Supabase (Modo Solo Lectura)
    const [packageSupplements, setPackageSupplements] = useState([]);
    const [packageSupplementsLoading, setPackageSupplementsLoading] = useState(false);
    const [packageSupplementsError, setPackageSupplementsError] = useState(null);
    const [packageSupplementsFetchSource, setPackageSupplementsFetchSource] = useState(null);

    // =========================================================================
    // CONTROL DE ACTIVACIÓN DE ESCRITURAS DE SUPLEMENTOS (FASE P7-E5A.7A)
    // =========================================================================
    // El frontend NO asume permisos por hostname ni por variables VITE_.
    // Permite administrar suplementos únicamente cuando el servidor confirme activamente
    // que el entorno (Preview) tiene habilitadas las operaciones de escritura.
    const [serverSupplementWritesEnabled, setServerSupplementWritesEnabled] = useState(false);
    const [checkingServerWrites, setCheckingServerWrites] = useState(false);

    const [suppFilterHouse, setSuppFilterHouse] = useState('all');
    const [suppFilterStatus, setSuppFilterStatus] = useState('all');
    const [isSupplementFormOpen, setIsSupplementFormOpen] = useState(false);
    const [editingSupplementId, setEditingSupplementId] = useState(null);
    const [supplementForm, setSupplementForm] = useState({
        house_id: 'gredos',
        date: '',
        name: '',
        amount: '',
        applies_to: 'both',
        is_active: true
    });
    const [supplementFormError, setSupplementFormError] = useState(null);
    const [supplementFormSuccess, setSupplementFormSuccess] = useState(null);
    const [supplementSaving, setSupplementSaving] = useState(false);
    const [supplementTogglingId, setSupplementTogglingId] = useState(null);
    const [supplementSyncWarning, setSupplementSyncWarning] = useState(null);
    const [simCheckIn, setSimCheckIn] = useState('');
    const [simCheckOut, setSimCheckOut] = useState('');

    // Master Rates States
    const currentHouse = houses.find(h => h.id === selectedHouse);
    const [masterNight, setMasterNight] = useState('');
    const [masterWeekly, setMasterWeekly] = useState('');
    const [masterMonthly, setMasterMonthly] = useState('');

    useEffect(() => {
        if (currentHouse) {
            setMasterNight(currentHouse.price_night || 185);
            setMasterWeekly(currentHouse.price_weekly || 960);
            setMasterMonthly(currentHouse.price_monthly || 2200);
        }
    }, [selectedHouse, houses]);

    // Admin Auth State for Temporadas Base (P2.2E3D)
    const { session, loading: authLoading, signOut } = useAuth();
    const [adminAuthStatus, setAdminAuthStatus] = useState('checking');
    const [isAdminAuthModalOpen, setIsAdminAuthModalOpen] = useState(false);
    const [adminAuthError, setAdminAuthError] = useState(null);
    const secureSeasonWritesEnabled = adminAuthStatus === 'authorized';

    const checkAdminAuthorization = useCallback(async (currentSession) => {
        if (!currentSession?.access_token) {
            setAdminAuthStatus('unauthenticated');
            setAdminAuthError(null);
            return false;
        }
        setAdminAuthStatus('checking');
        setAdminAuthError(null);
        try {
            const res = await fetch('/api/auth/check', {
                method: 'GET',
                headers: { 'Authorization': `Bearer ${currentSession.access_token}` }
            });
            if (res.status === 200) {
                setAdminAuthStatus('authorized');
                setAdminAuthError(null);
                return true;
            } else if (res.status === 401) {
                await signOut();
                setAdminAuthStatus('unauthenticated');
                setAdminAuthError('Tu sesión ha expirado. Identifícate de nuevo.');
                return false;
            } else if (res.status === 403) {
                await signOut();
                setAdminAuthStatus('forbidden');
                setAdminAuthError('Tu usuario no dispone de permisos para modificar tarifas.');
                return false;
            } else {
                setAdminAuthStatus('error');
                setAdminAuthError('No se ha podido comprobar la autorización.');
                return false;
            }
        } catch {
            setAdminAuthStatus('error');
            setAdminAuthError('No se ha podido comprobar la autorización.');
            return false;
        }
    }, [signOut]);

    useEffect(() => {
        if (authLoading) {
            setAdminAuthStatus('checking');
            return;
        }
        if (!session) {
            setAdminAuthStatus('unauthenticated');
            return;
        }
        checkAdminAuthorization(session);
    }, [session, authLoading, checkAdminAuthorization]);

    const handleAdminAuthenticated = async (newSession) => {
        const isAuthorized = await checkAdminAuthorization(newSession);
        if (isAuthorized) {
            setIsAdminAuthModalOpen(false);
        }
    };

    // Pricing Seasons States & Handlers
    const [showHistoricalSeasons, setShowHistoricalSeasons] = useState(false);
    const [isSeasonFormOpen, setIsSeasonFormOpen] = useState(false);
    const [editingSeasonId, setEditingSeasonId] = useState(null);
    const [seasonSaving, setSeasonSaving] = useState(false);
    const [deletingSeasonId, setDeletingSeasonId] = useState(null);

    const initialSeasonForm = {
        name: '',
        start_date: '',
        end_date: '',
        price_weekday: '',
        price_weekend: '',
        min_stay: '2',
        price_weekly: '',
        price_monthly: ''
    };
    const [seasonForm, setSeasonForm] = useState(initialSeasonForm);

    // Pricing Special Periods States (P3.6-B + P7-C9B Season Grouping)
    const [showHistoricalSpecialPeriods, setShowHistoricalSpecialPeriods] = useState(false);
    const [openSpecialSeasonGroups, setOpenSpecialSeasonGroups] = useState({});
    const [isSpecialPeriodFormOpen, setIsSpecialPeriodFormOpen] = useState(false);
    const [editingSpecialPeriodId, setEditingSpecialPeriodId] = useState(null);
    const [specialPeriodSaving, setSpecialPeriodSaving] = useState(false);
    const [specialPeriodGridCols, setSpecialPeriodGridCols] = useState(() => {
        if (typeof window === 'undefined') return 7;
        return calculateResponsiveSpecialPeriodColumns(window.innerWidth);
    });

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handleResize = () => {
            setSpecialPeriodGridCols(calculateResponsiveSpecialPeriodColumns(window.innerWidth));
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);
    const [deletingSpecialPeriodId, setDeletingSpecialPeriodId] = useState(null);

    const handleToggleSpecialSeasonGroup = (groupKey) => {
        setOpenSpecialSeasonGroups(prev => toggleSpecialSeasonGroupState(prev, groupKey));
    };

    const initialSpecialPeriodForm = createInitialSpecialPeriodForm();
    const [specialPeriodForm, setSpecialPeriodForm] = useState(() => createInitialSpecialPeriodForm());

    // Reset season & special period forms if selectedHouse changes
    useEffect(() => {
        setIsSeasonFormOpen(false);
        setEditingSeasonId(null);
        setSeasonForm(initialSeasonForm);
        setIsSpecialPeriodFormOpen(false);
        setEditingSpecialPeriodId(null);
        setSpecialPeriodForm(initialSpecialPeriodForm);
        setOpenSpecialSeasonGroups({});
    }, [selectedHouse]);

    const formatDateSpanish = (dateStr) => {
        if (!dateStr) return '';
        const [year, month, day] = dateStr.split('-');
        return `${day}/${month}/${year}`;
    };

    // FASE P7-E5A.3 — Validaciones y Manejadores de Suplementos de Paquete (Modo Simulado)
    const validateSupplementForm = (formData, existingId = null) => {
        if (!formData.house_id || (formData.house_id !== 'gredos' && formData.house_id !== 'valles')) {
            return 'Debes seleccionar una casa válida (Gredos o Valles).';
        }
        if (!formData.date || !/^\d{4}-\d{2}-\d{2}$/.test(formData.date)) {
            return 'Debes indicar una fecha válida en formato YYYY-MM-DD.';
        }
        const [y, m, d] = formData.date.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCFullYear() !== y || (dt.getUTCMonth() + 1) !== m || dt.getUTCDate() !== d) {
            return 'La fecha introducida no existe en el calendario.';
        }
        if (!formData.name || !formData.name.trim()) {
            return 'El concepto del suplemento es obligatorio.';
        }
        if (formData.name.trim().length > 100) {
            return 'El concepto no puede superar los 100 caracteres.';
        }
        const amt = Number(formData.amount);
        if (formData.amount === '' || Number.isNaN(amt) || !Number.isFinite(amt) || amt <= 0) {
            return 'El importe debe ser un número positivo mayor que 0.';
        }
        const rounded = Math.round(amt * 100) / 100;
        if (Math.abs(amt - rounded) > 0.00001) {
            return 'El importe no puede tener más de dos decimales.';
        }
        if (!['weekly', 'monthly', 'both'].includes(formData.applies_to)) {
            return 'El ámbito debe ser Semanal, Mensual o Ambos.';
        }
        if (formData.is_active !== undefined && typeof formData.is_active !== 'boolean') {
            return 'El estado debe ser Activo o Inactivo.';
        }
        // Duplicados por casa, fecha y concepto
        const isDuplicate = packageSupplements.some(item => {
            if (existingId && item.id === existingId) return false;
            return item.house_id === formData.house_id &&
                   item.date === formData.date &&
                   item.name.trim().toLowerCase() === formData.name.trim().toLowerCase();
        });
        if (isDuplicate) {
            return 'Ya existe un suplemento para esta casa con el mismo concepto en la fecha seleccionada.';
        }
        return null;
    };

    const checkServerWriteCapability = useCallback(async (token) => {
        if (!token) {
            setServerSupplementWritesEnabled(false);
            return false;
        }
        setCheckingServerWrites(true);
        try {
            // Consulta de solo lectura al servidor con check_writes=true (sin efectos secundarios ni mutaciones)
            const res = await fetch('/api/pricing-package-supplements?check_writes=true', {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`
                }
            });

            // Soporte de cabecera directa si el servidor la emite
            const writesHeader = res.headers?.get ? res.headers.get('x-package-supplements-writes') : null;
            if (writesHeader === 'enabled') {
                setServerSupplementWritesEnabled(true);
                return true;
            } else if (writesHeader === 'disabled') {
                setServerSupplementWritesEnabled(false);
                return false;
            }

            // Lectura del cuerpo de respuesta explícito { ok: true, writes_enabled: true/false }
            if (res.ok) {
                const data = await res.json().catch(() => ({}));
                if (data && typeof data === 'object' && data.writes_enabled === true) {
                    setServerSupplementWritesEnabled(true);
                    return true;
                }
            }

            // Cualquier error de autenticación (401/403), falta de permisos o respuesta inesperada: deshabilitar escrituras
            setServerSupplementWritesEnabled(false);
            return false;
        } catch {
            // Error de red: fail-safe cerrado
            setServerSupplementWritesEnabled(false);
            return false;
        } finally {
            setCheckingServerWrites(false);
        }
    }, []);

    const handleStartNewSupplement = () => {
        if (supplementSaving || Boolean(supplementTogglingId)) return;
        setEditingSupplementId(null);
        setSupplementForm({
            house_id: selectedHouse || 'gredos',
            date: '',
            name: '',
            amount: '',
            applies_to: 'both',
            is_active: true
        });
        setSupplementFormError(null);
        setSupplementFormSuccess(null);
        setIsSupplementFormOpen(true);
    };

    const handleStartEditSupplement = (supp) => {
        if (supplementSaving || Boolean(supplementTogglingId)) return;
        setEditingSupplementId(supp.id);
        setSupplementForm({
            house_id: supp.house_id,
            date: supp.date,
            name: supp.name,
            amount: supp.amount.toString(),
            applies_to: supp.applies_to || 'both',
            is_active: supp.is_active !== false
        });
        setSupplementFormError(null);
        setSupplementFormSuccess(null);
        setIsSupplementFormOpen(true);
    };

    const handleCancelSupplementForm = () => {
        if (supplementSaving) return;
        setIsSupplementFormOpen(false);
        setEditingSupplementId(null);
        setSupplementFormError(null);
        setSupplementFormSuccess(null);
    };

    const handleSaveSupplement = async (e) => {
        if (e) e.preventDefault();
        if (supplementSaving || Boolean(supplementTogglingId)) return;

        if (!serverSupplementWritesEnabled) {
            setSupplementFormError('Operación bloqueada: las escrituras de suplementos están deshabilitadas en el servidor para este entorno.');
            return;
        }

        if (!session?.access_token) {
            setSupplementFormError('Sesión administrativa requerida para guardar suplementos. Identifícate de nuevo.');
            return;
        }

        const err = validateSupplementForm(supplementForm, editingSupplementId);
        if (err) {
            setSupplementFormError(err);
            return;
        }

        setSupplementSaving(true);
        setSupplementFormError(null);
        setSupplementFormSuccess(null);

        const cleanPayload = {
            house_id: supplementForm.house_id,
            date: supplementForm.date,
            name: supplementForm.name.trim(),
            amount: Math.round(Number(supplementForm.amount) * 100) / 100,
            applies_to: supplementForm.applies_to,
            is_active: Boolean(supplementForm.is_active)
        };

        try {
            let res;
            if (editingSupplementId) {
                // PATCH: Modificación de suplemento existente (house_id es inmutable)
                const patchPayload = {
                    date: cleanPayload.date,
                    name: cleanPayload.name,
                    amount: cleanPayload.amount,
                    applies_to: cleanPayload.applies_to,
                    is_active: cleanPayload.is_active
                };
                res = await fetch(`/api/pricing-package-supplements?id=${editingSupplementId}`, {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify(patchPayload)
                });
            } else {
                // POST: Creación de nuevo suplemento
                res = await fetch('/api/pricing-package-supplements', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify(cleanPayload)
                });
            }

            const data = await res.json().catch(() => ({}));

            if (res.ok) {
                // Operación guardada exitosamente en el servidor
                const refreshResult = await fetchPackageSupplements();

                if (refreshResult?.success) {
                    // Caso 1: Operación guardada Y lista actualizada
                    setSupplementSyncWarning(null);
                    setSupplementFormSuccess(editingSupplementId ? 'Suplemento actualizado con éxito.' : 'Suplemento creado con éxito.');
                    setTimeout(() => {
                        setIsSupplementFormOpen(false);
                        setEditingSupplementId(null);
                        setSupplementFormSuccess(null);
                        setSupplementFormError(null);
                    }, 1000);
                } else {
                    // Caso 2: Operación guardada PERO lista no actualizada
                    setSupplementSyncWarning(
                        `El suplemento se guardó correctamente en el servidor, pero no se pudo actualizar la lista en pantalla automáticamente (${refreshResult?.error || 'error al refrescar'}). Pulsa «Reintentar Sincronización» para refrescar la lista.`
                    );
                    setIsSupplementFormOpen(false);
                    setEditingSupplementId(null);
                    setSupplementFormSuccess(null);
                    setSupplementFormError(null);
                }
                return;
            }

            // Caso 3: Operación rechazada sin cambios - Formulario permanece abierto con los datos intactos
            if (res.status === 401) {
                setSupplementFormError('Tu sesión de administrador ha expirado (401). Identifícate de nuevo.');
            } else if (res.status === 403) {
                if (data?.code === 'WRITE_OPERATIONS_DISABLED') {
                    setServerSupplementWritesEnabled(false);
                    setSupplementFormError(data?.error || 'Operación bloqueada: las escrituras de suplementos están deshabilitadas en el servidor para este entorno.');
                } else {
                    setSupplementFormError('Acceso denegado (403): Tu usuario no dispone de permisos de administrador para guardar suplementos.');
                }
            } else if (res.status === 409) {
                setSupplementFormError(data?.error || 'Ya existe un suplemento con el mismo concepto para esta casa en la fecha seleccionada (409).');
            } else if (res.status === 503) {
                setSupplementFormError(data?.error || 'La tabla de suplementos aún no está inicializada en la base de datos (503).');
            } else {
                setSupplementFormError(data?.error || `Error al guardar el suplemento (HTTP ${res.status}).`);
            }
        } catch (fetchErr) {
            // Caso 3: Error de red - Sin cambios en servidor, datos intactos en formulario
            console.error('[handleSaveSupplement] Error de red:', fetchErr);
            setSupplementFormError(`Error de red al conectar con el servidor: ${fetchErr.message}`);
        } finally {
            setSupplementSaving(false);
        }
    };

    const handleToggleSupplementStatus = async (suppId) => {
        if (!serverSupplementWritesEnabled) {
            alert('Operación bloqueada: las escrituras de suplementos están deshabilitadas en el servidor para este entorno.');
            return;
        }

        if (supplementSaving || Boolean(supplementTogglingId)) {
            return;
        }

        if (!session?.access_token) {
            alert('Sesión administrativa requerida para modificar suplementos.');
            return;
        }

        const targetSupp = packageSupplements.find(s => s.id === suppId);
        if (!targetSupp) return;

        setSupplementTogglingId(suppId);
        const willActivate = !targetSupp.is_active;

        try {
            let res;
            if (willActivate) {
                // Reactivación lógica vía PATCH
                res = await fetch(`/api/pricing-package-supplements?id=${suppId}`, {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify({ is_active: true })
                });
            } else {
                // Desactivación lógica segura vía DELETE (is_active = false)
                res = await fetch(`/api/pricing-package-supplements?id=${suppId}`, {
                    method: 'DELETE',
                    headers: {
                        'Authorization': `Bearer ${session.access_token}`
                    }
                });
            }

            const data = await res.json().catch(() => ({}));

            if (res.ok) {
                const refreshResult = await fetchPackageSupplements();
                if (refreshResult?.success) {
                    setSupplementSyncWarning(null);
                } else {
                    setSupplementSyncWarning(
                        `El estado del suplemento se modificó con éxito en el servidor, pero falló la recarga visual de la lista (${refreshResult?.error || 'error al refrescar'}). Pulsa «Reintentar Sincronización» para refrescar.`
                    );
                }
                return;
            }

            // Operación rechazada sin cambios
            if (res.status === 401) {
                alert('Tu sesión de administrador ha expirado (401). Identifícate de nuevo.');
            } else if (res.status === 403) {
                if (data?.code === 'WRITE_OPERATIONS_DISABLED') {
                    setServerSupplementWritesEnabled(false);
                    alert(data?.error || 'Operación bloqueada: las escrituras de suplementos están deshabilitadas en el servidor para este entorno.');
                } else {
                    alert('Acceso denegado (403): Tu usuario no dispone de permisos de administrador para modificar suplementos.');
                }
            } else if (res.status === 503) {
                alert(data?.error || 'La base de datos no está disponible temporalmente (503).');
            } else {
                alert(data?.error || `Error al cambiar el estado del suplemento (HTTP ${res.status}).`);
            }
        } catch (fetchErr) {
            console.error('[handleToggleSupplementStatus] Error de red:', fetchErr);
            alert(`Error de red al cambiar el estado del suplemento: ${fetchErr.message}`);
        } finally {
            setSupplementTogglingId(null);
        }
    };

    const fetchPackageSupplements = useCallback(async () => {
        setPackageSupplementsLoading(true);
        setPackageSupplementsError(null);
        try {
            // Lectura administrativa obligatoria: NO se utiliza lectura pública como sustituto silencioso
            if (!session?.access_token) {
                setPackageSupplements([]);
                setPackageSupplementsFetchSource(null);
                setServerSupplementWritesEnabled(false);
                const errMsg = 'Identificación administrativa requerida para consultar y gestionar suplementos de paquete.';
                setPackageSupplementsError(errMsg);
                return { success: false, error: errMsg };
            }

            const res = await fetch('/api/pricing-package-supplements', {
                headers: {
                    'Authorization': `Bearer ${session.access_token}`
                }
            });

            if (res.ok) {
                const data = await res.json();
                setPackageSupplements(Array.isArray(data) ? data : []);
                setPackageSupplementsFetchSource('admin');
                setPackageSupplementsError(null);
                // Consultar confirmación activa del servidor sobre capacidades de escritura
                await checkServerWriteCapability(session.access_token);
                return { success: true, count: Array.isArray(data) ? data.length : 0 };
            }

            // Gestión explícita de errores sin sustitución silenciosa
            let errMsg = `Error del servidor al recuperar suplementos (HTTP ${res.status}).`;
            if (res.status === 401) {
                errMsg = 'Tu sesión de administrador ha expirado (401). Identifícate de nuevo.';
            } else if (res.status === 403) {
                errMsg = 'Acceso denegado (403): Tu usuario no dispone de permisos de administrador para suplementos.';
            } else {
                const errPayload = await res.json().catch(() => ({}));
                if (errPayload?.error) errMsg = errPayload.error;
            }

            setPackageSupplements([]);
            setPackageSupplementsFetchSource(null);
            setPackageSupplementsError(errMsg);
            return { success: false, error: errMsg };
        } catch (err) {
            console.error('[packageSupplements] Error de conexión:', err);
            const errMsg = `Error de red al conectar con el endpoint administrativo de suplementos: ${err.message}`;
            setPackageSupplements([]);
            setPackageSupplementsFetchSource(null);
            setPackageSupplementsError(errMsg);
            return { success: false, error: errMsg };
        } finally {
            setPackageSupplementsLoading(false);
        }
    }, [session?.access_token]);

    useEffect(() => {
        // Carga inicial controlada sin peticiones repetitivas ni bucles (P7-E5A.8B)
        if (session?.access_token && packageSupplementsFetchSource === null && !packageSupplementsLoading && !packageSupplementsError) {
            fetchPackageSupplements();
        }
    }, [session?.access_token, packageSupplementsFetchSource, packageSupplementsLoading, packageSupplementsError, fetchPackageSupplements]);

    const filteredSupplements = useMemo(() => {
        return packageSupplements
            .filter(item => {
                if (suppFilterHouse !== 'all' && item.house_id !== suppFilterHouse) return false;
                if (suppFilterStatus === 'active' && !item.is_active) return false;
                if (suppFilterStatus === 'inactive' && item.is_active) return false;
                return true;
            })
            .sort((a, b) => a.date.localeCompare(b.date));
    }, [packageSupplements, suppFilterHouse, suppFilterStatus]);

    const handleStartNewSeason = () => {
        setEditingSeasonId(null);
        setSeasonForm(initialSeasonForm);
        setIsSeasonFormOpen(true);
    };

    const handleStartEditSeason = (season) => {
        setEditingSeasonId(season.id);
        setSeasonForm({
            name: season.name || '',
            start_date: season.start_date || '',
            end_date: season.end_date || '',
            price_weekday: season.price_weekday?.toString() || '',
            price_weekend: season.price_weekend?.toString() || '',
            min_stay: season.min_stay?.toString() || '2',
            price_weekly: season.price_weekly?.toString() || '',
            price_monthly: season.price_monthly?.toString() || ''
        });
        setIsSeasonFormOpen(true);
    };

    const handleCancelSeasonForm = () => {
        setIsSeasonFormOpen(false);
        setEditingSeasonId(null);
        setSeasonForm(initialSeasonForm);
    };

    const handleSaveSeason = async () => {
        if (!secureSeasonWritesEnabled) return;
        if (seasonSaving) return;

        if (!session?.access_token) {
            setAdminAuthStatus('unauthenticated');
            alert('Tu sesión ha expirado o no está activa. Identifícate de nuevo.');
            return;
        }

        const nameTrimmed = seasonForm.name.trim();
        if (!nameTrimmed) {
            alert('Por favor indica un nombre para la temporada.');
            return;
        }
        if (!seasonForm.start_date || !seasonForm.end_date) {
            alert('Por favor selecciona las fechas de inicio y fin.');
            return;
        }
        if (seasonForm.end_date < seasonForm.start_date) {
            alert('La fecha de fin no puede ser anterior a la de inicio.');
            return;
        }

        const pWeekday = parseFloat(seasonForm.price_weekday);
        const pWeekend = parseFloat(seasonForm.price_weekend);
        const mStay = parseInt(seasonForm.min_stay, 10);
        const pWeekly = parseFloat(seasonForm.price_weekly);
        const pMonthly = parseFloat(seasonForm.price_monthly);

        if (isNaN(pWeekday) || pWeekday <= 0) {
            alert('El precio Dom–Jue debe ser un número mayor que 0.');
            return;
        }
        if (isNaN(pWeekend) || pWeekend <= 0) {
            alert('El precio Vie–Sáb debe ser un número mayor que 0.');
            return;
        }
        if (isNaN(mStay) || mStay < 1) {
            alert('La estancia mínima debe ser un número entero mayor o igual a 1.');
            return;
        }
        if (isNaN(pWeekly) || pWeekly <= 0) {
            alert('La oferta de 6 noches debe ser un número mayor que 0.');
            return;
        }
        if (isNaN(pMonthly) || pMonthly <= 0) {
            alert('La oferta de 28 noches debe ser un número mayor que 0.');
            return;
        }

        setSeasonSaving(true);
        try {
            if (editingSeasonId) {
                const updatePayload = {
                    name: nameTrimmed,
                    start_date: seasonForm.start_date,
                    end_date: seasonForm.end_date,
                    price_weekday: pWeekday,
                    price_weekend: pWeekend,
                    min_stay: mStay,
                    price_weekly: pWeekly,
                    price_monthly: pMonthly
                };
                await updatePricingSeason(editingSeasonId, updatePayload, session.access_token);
            } else {
                const createPayload = {
                    house_id: selectedHouse,
                    name: nameTrimmed,
                    start_date: seasonForm.start_date,
                    end_date: seasonForm.end_date,
                    price_weekday: pWeekday,
                    price_weekend: pWeekend,
                    min_stay: mStay,
                    price_weekly: pWeekly,
                    price_monthly: pMonthly
                };
                await createPricingSeason(createPayload, session.access_token);
            }
            setIsSeasonFormOpen(false);
            setEditingSeasonId(null);
            setSeasonForm(initialSeasonForm);
        } catch (err) {
            console.error('Error al guardar temporada:', err);
            if (err?.status === 401) {
                await signOut();
                setAdminAuthStatus('unauthenticated');
                alert('Tu sesión ha caducado. Identifícate de nuevo.');
            } else if (err?.status === 403) {
                await signOut();
                setAdminAuthStatus('forbidden');
                alert('Tu usuario no dispone de permisos para modificar tarifas.');
            } else if (err?.status === 409 || err?.code === '23P01' || err?.message?.includes('pricing_seasons_no_overlap')) {
                alert('Las fechas indicadas se solapan con otra temporada existente para esta casa.');
            } else if (err?.status === 404) {
                alert('La temporada que intentas modificar ya no existe.');
            } else {
                alert('No se ha podido guardar la temporada.');
            }
        } finally {
            setSeasonSaving(false);
        }
    };

    const handleDeleteSeason = async (season) => {
        if (!secureSeasonWritesEnabled) return;
        if (deletingSeasonId) return;

        if (!session?.access_token) {
            setAdminAuthStatus('unauthenticated');
            alert('Tu sesión ha expirado o no está activa. Identifícate de nuevo.');
            return;
        }

        const todayStr = formatLocalDate(new Date());
        const isFuture = season.start_date > todayStr;
        const confirmMsg = isFuture
            ? `¿Eliminar la temporada "${season.name}"?\n\nLas fechas volverán a utilizar las Tarifas Maestras como respaldo mientras no exista otra temporada.`
            : `ATENCIÓN:\n\nVas a eliminar una temporada vigente o histórica.\n\nEsto NO modificará las reservas ya confirmadas, NO modificará calendar_settings y NO modificará houses.\n\nEstas fechas dejarán de tener esta temporada base específica.\n\n¿Deseas continuar?`;

        if (!window.confirm(confirmMsg)) return;

        setDeletingSeasonId(season.id);
        try {
            await deletePricingSeason(season.id, session.access_token);
            if (editingSeasonId === season.id) {
                setIsSeasonFormOpen(false);
                setEditingSeasonId(null);
                setSeasonForm(initialSeasonForm);
            }
        } catch (err) {
            console.error('Error al eliminar temporada:', err);
            if (err?.status === 401) {
                await signOut();
                setAdminAuthStatus('unauthenticated');
                alert('Tu sesión ha caducado. Identifícate de nuevo.');
            } else if (err?.status === 403) {
                await signOut();
                setAdminAuthStatus('forbidden');
                alert('Tu usuario no dispone de permisos para modificar tarifas.');
            } else if (err?.status === 404) {
                alert('La temporada que intentas eliminar ya no existe.');
            } else {
                alert('No se ha podido eliminar la temporada.');
            }
        } finally {
            setDeletingSeasonId(null);
        }
    };

    // Special Periods Handlers (P3.6-B + P7-C6 Daily Rates Editor)
    const handleStartNewSpecialPeriod = () => {
        setEditingSpecialPeriodId(null);
        setSpecialPeriodForm(createInitialSpecialPeriodForm());
        setIsSpecialPeriodFormOpen(true);
    };

    const handleStartEditSpecialPeriod = (period) => {
        setEditingSpecialPeriodId(period.id);
        setSpecialPeriodForm(createEditSpecialPeriodForm(period));
        setIsSpecialPeriodFormOpen(true);
    };

    const handleCancelSpecialPeriodForm = () => {
        setIsSpecialPeriodFormOpen(false);
        setEditingSpecialPeriodId(null);
        setSpecialPeriodForm(createInitialSpecialPeriodForm());
    };

    const handleSpecialPeriodDateChange = (field, newValue) => {
        const result = applySpecialPeriodDateChange(specialPeriodForm, field, newValue, window.confirm);
        if (result.updated) {
            setSpecialPeriodForm(result.form);
        }
    };

    const handleSpecialPeriodCommonChange = (field, newValue) => {
        setSpecialPeriodForm(prev => applySpecialPeriodCommonValueChange(prev, field, newValue));
    };

    const handleApplyCommonValuesToAllSpecialDays = () => {
        const result = applyCommonValuesToAllSpecialDays(specialPeriodForm, window.confirm);
        if (result.applied) {
            setSpecialPeriodForm(result.form);
        }
    };

    const handleSpecialSingleDayChange = (dateStr, key, value) => {
        setSpecialPeriodForm(prev => updateSingleSpecialDayRate(prev, dateStr, key, value));
    };

    const handleSaveSpecialPeriod = async () => {
        if (!secureSeasonWritesEnabled) return;
        if (specialPeriodSaving) return;

        if (!session?.access_token) {
            setAdminAuthStatus('unauthenticated');
            alert('Tu sesión ha expirado o no está activa. Identifícate de nuevo.');
            return;
        }

        const validation = validateAndBuildSpecialPeriodPayload({
            form: specialPeriodForm,
            houseId: selectedHouse,
            existingPeriods: pricingSpecialPeriods || [],
            editingId: editingSpecialPeriodId
        });

        if (!validation.valid) {
            alert(validation.error);
            return;
        }

        setSpecialPeriodSaving(true);
        try {
            if (editingSpecialPeriodId) {
                await updatePricingSpecialPeriod(editingSpecialPeriodId, validation.payload, session.access_token);
            } else {
                await createPricingSpecialPeriod(validation.payload, session.access_token);
            }
            setIsSpecialPeriodFormOpen(false);
            setEditingSpecialPeriodId(null);
            setSpecialPeriodForm(createInitialSpecialPeriodForm());
        } catch (err) {
            console.error('Error al guardar periodo especial:', err);
            if (err?.status === 401) {
                await signOut();
                setAdminAuthStatus('unauthenticated');
                alert('Tu sesión ha caducado. Identifícate de nuevo.');
            } else if (err?.status === 403) {
                await signOut();
                setAdminAuthStatus('forbidden');
                alert('Tu usuario no dispone de permisos para modificar tarifas.');
            } else if (err?.status === 409 || err?.code === '23P01' || err?.message?.includes('pricing_special_periods_no_overlap')) {
                alert('Las fechas indicadas se solapan con otro Periodo Especial existente para esta casa.');
            } else if (err?.status === 404) {
                alert('El periodo especial que intentas modificar ya no existe.');
            } else {
                alert(err?.message || 'No se ha podido guardar el periodo especial.');
            }
        } finally {
            setSpecialPeriodSaving(false);
        }
    };

    const handleDeleteSpecialPeriod = async (period) => {
        if (!secureSeasonWritesEnabled) return;
        if (deletingSpecialPeriodId) return;

        if (!session?.access_token) {
            setAdminAuthStatus('unauthenticated');
            alert('Tu sesión ha expirado o no está activa. Identifícate de nuevo.');
            return;
        }

        const confirmMsg = `¿Seguro que quieres eliminar el periodo especial "${period.name}"?\n\nEsta acción eliminará su configuración de Periodos Especiales.\n\nNo modificará reservas existentes.`;

        if (!window.confirm(confirmMsg)) return;

        setDeletingSpecialPeriodId(period.id);
        try {
            await deletePricingSpecialPeriod(period.id, session.access_token);
            if (editingSpecialPeriodId === period.id) {
                setIsSpecialPeriodFormOpen(false);
                setEditingSpecialPeriodId(null);
                setSpecialPeriodForm(initialSpecialPeriodForm);
            }
        } catch (err) {
            console.error('Error al eliminar periodo especial:', err);
            if (err?.status === 401) {
                await signOut();
                setAdminAuthStatus('unauthenticated');
                alert('Tu sesión ha caducado. Identifícate de nuevo.');
            } else if (err?.status === 403) {
                await signOut();
                setAdminAuthStatus('forbidden');
                alert('Tu usuario no dispone de permisos para modificar tarifas.');
            } else if (err?.status === 404) {
                alert('El periodo especial que intentas eliminar ya no existe.');
            } else {
                alert('No se ha podido eliminar el periodo especial.');
            }
        } finally {
            setDeletingSpecialPeriodId(null);
        }
    };

    // Bulk Mode States
    const [isBulkMode, setIsBulkMode] = useState(false);
    const [bulkStart, setBulkStart] = useState('');
    const [bulkEnd, setBulkEnd] = useState('');
    const [selectedWeekdays, setSelectedWeekdays] = useState([false, false, false, false, false, true, true]); // Por defecto Viernes y Sabado
    const [bulkPrice, setBulkPrice] = useState('');
    const [bulkMinStay, setBulkMinStay] = useState('2');
    const [bulkIsBlocked, setBulkIsBlocked] = useState(false);

    // Helpers
    const formatLocalDate = (date) => {
        const d = new Date(date);
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    // Helpers para Calendario de Tarifas Efectivas
    const formatPrice = (p) => {
        if (p === null || p === undefined) return '';
        if (Number.isInteger(p)) return `${p} €`;
        return `${p.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    };

    const formatMobilePrice = (p) => {
        if (p === null || p === undefined) return '--';
        const num = Number(p);
        if (Number.isNaN(num)) return '--';
        if (Number.isInteger(num)) return String(num);
        return num.toLocaleString('es-ES', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
        });
    };

    const getMobileShortLabel = (rate) => {
        if (!rate) return '';
        if (rate.source === 'manual') return 'Man';
        if (rate.source === 'season') {
            return rate.label === 'Fin de sem.' ? 'FDS' : 'Lab';
        }
        if (rate.source === 'master') return 'Base';
        if (rate.source === 'none') return '--';
        if (rate.source === 'special') {
            const name = rate.label || 'Esp';
            return name.length > 4 ? name.slice(0, 3) : name;
        }
        return rate.label || '';
    };

    const renderCalendar = () => {
        const year = currentMonth.getFullYear();
        const month = currentMonth.getMonth();
        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();

        // Adjust for Monday start (0=Mon, 6=Sun)
        let startOffset = firstDay === 0 ? 6 : firstDay - 1;

        const days = [];
        // Empty cells
        for (let i = 0; i < startOffset; i++) days.push(<div key={`empty-${i}`} className="cal-day empty" style={{ minWidth: 0 }}></div>);

        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const setting = calendarSettings.find(s => s.date === dateStr && s.house_id === selectedHouse);

            const isSelected = selectedDate === dateStr;

            const hasSeason = (pricingSeasons || []).some(
                s => s && s.house_id === selectedHouse && s.start_date <= dateStr && dateStr <= s.end_date
            );

            const effectiveRate = resolveEffectiveRate({
                dateStr,
                houseId: selectedHouse,
                house: currentHouse,
                calendarSettings,
                pricingSeasons,
                pricingSpecialPeriods,
                defaultMinStay: 2
            });

            const hasOverride = effectiveRate.hasOverride;
            const isBlockedDay = effectiveRate.isBlocked;

            const isManual = effectiveRate.source === 'manual';
            const isMaster = effectiveRate.source === 'master';
            const isSpecial = effectiveRate.source === 'special';
            const hasValidPrice = effectiveRate.price !== null;

            const priceColor = effectiveRate.isBlocked
                ? 'var(--color-text-muted)'
                : isManual
                    ? 'var(--color-primary)'
                    : isSpecial
                        ? '#7c3aed'
                        : isMaster
                            ? '#4b5563'
                            : 'var(--color-text)';

            const priceWeight = isManual || isSpecial ? 800 : (isMaster ? 600 : 700);

            const displayLabel = !hasSeason && isMaster
                ? 'Maestra'
                : effectiveRate.label;

            const labelColor = !hasSeason && !isManual && !isSpecial
                ? '#6b7280'
                : isSpecial
                    ? '#7c3aed'
                    : isManual
                        ? 'var(--color-primary)'
                        : 'var(--color-text-muted)';

            days.push(
                <div
                    key={d}
                    onClick={() => handleDateClick(dateStr, setting)}
                    className={`cal-day ${isSelected ? 'selected' : ''} ${hasOverride && setting?.price_override ? 'override' : ''} ${isBlockedDay ? 'blocked' : ''} ${!hasSeason ? 'no-season' : ''}`}
                    style={{
                        position: 'relative',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        minHeight: '82px',
                        padding: '6px 4px 5px',
                        border: '1px solid var(--color-border-light)',
                        cursor: 'pointer',
                        borderRadius: '10px',
                        transition: 'all 0.2s',
                        backgroundColor: isSelected
                            ? 'var(--color-primary-light)'
                            : (isBlockedDay
                                ? 'rgba(239, 68, 68, 0.04)'
                                : (!hasSeason ? '#f9fafb' : 'transparent')),
                        borderColor: isSelected ? 'var(--color-primary)' : 'var(--color-border-light)',
                        boxSizing: 'border-box',
                        minWidth: 0
                    }}
                >
                    {/* Fila superior: número de día e indicador de bloqueo */}
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', width: '100%', position: 'relative', minWidth: 0 }}>
                        <span className="cal-day-num" style={{ fontSize: '1.05rem', fontWeight: 700, lineHeight: 1 }}>{d}</span>
                        {isBlockedDay && (
                            <div className="cal-day-ban" style={{ position: 'absolute', top: 0, right: 0, color: '#ef4444', display: 'flex', alignItems: 'center' }}>
                                <Ban className="cal-ban-icon" size={12} />
                            </div>
                        )}
                    </div>

                    {/* Zona central: precio efectivo destacado o candado si no hay tarifa calculable */}
                    <div style={{ margin: '2px 0', textAlign: 'center', width: '100%', minWidth: 0 }}>
                        {hasValidPrice ? (
                            <>
                                {/* PC: Precio con símbolo € */}
                                <span
                                    className="cal-day-price cal-day-price-pc"
                                    style={{
                                        fontSize: '0.85rem',
                                        fontWeight: priceWeight,
                                        color: priceColor,
                                        textDecoration: effectiveRate.isBlocked ? 'line-through' : 'none',
                                        opacity: effectiveRate.isBlocked ? 0.65 : 1,
                                        display: 'block',
                                        lineHeight: 1.2
                                    }}
                                >
                                    {formatPrice(effectiveRate.price)}
                                </span>

                                {/* Móvil: Precio compacto sin símbolo € */}
                                <span
                                    className="cal-day-price cal-day-price-mobile"
                                    style={{
                                        fontSize: '0.75rem',
                                        fontWeight: priceWeight,
                                        color: priceColor,
                                        textDecoration: effectiveRate.isBlocked ? 'line-through' : 'none',
                                        opacity: effectiveRate.isBlocked ? 0.65 : 1,
                                        lineHeight: 1.2,
                                        whiteSpace: 'nowrap'
                                    }}
                                >
                                    {formatMobilePrice(effectiveRate.price)}
                                </span>
                            </>
                        ) : (
                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '2px 0' }} title="Sin tarifa calculable">
                                <Lock className="cal-lock-icon" size={13} style={{ color: '#9ca3af' }} />
                            </div>
                        )}
                    </div>

                    {/* Zona inferior: PC (etiqueta + mín. Xn) vs Móvil (Xn) */}
                    {/* PC: Etiqueta de origen y estancia mínima (>1024px) */}
                    <div className="cal-day-pc-detail" style={{ width: '100%', textAlign: 'center', minWidth: 0 }}>
                        <span
                            className="cal-day-label"
                            title={!hasSeason && isMaster ? 'Tarifa Maestra de la casa (sin temporada)' : effectiveRate.label}
                            style={{
                                fontSize: '0.65rem',
                                fontWeight: 600,
                                color: labelColor,
                                maxWidth: '100%',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                display: 'block',
                                lineHeight: 1.1
                            }}
                        >
                            {displayLabel}
                        </span>
                        {hasValidPrice && (
                            <span
                                className="cal-day-min-stay"
                                style={{
                                    fontSize: '0.62rem',
                                    fontWeight: 500,
                                    color: effectiveRate.minStay > 2 ? '#4f46e5' : 'var(--color-text-muted)',
                                    display: 'block',
                                    lineHeight: 1.1,
                                    marginTop: '1px'
                                }}
                            >
                                mín. {effectiveRate.minStay}n
                            </span>
                        )}
                    </div>

                    {/* Móvil: Estancia mínima compacta Xn (<=1024px) o "Sin tarifa" */}
                    <div className="cal-day-mobile-detail" style={{ width: '100%', textAlign: 'center', minWidth: 0 }}>
                        {hasValidPrice ? (
                            <span
                                className="cal-day-min-stay-mobile"
                                style={{
                                    fontSize: '0.68rem',
                                    fontWeight: 600,
                                    color: effectiveRate.minStay > 2 ? '#4f46e5' : 'var(--color-text-muted)',
                                    display: 'block',
                                    lineHeight: 1.1
                                }}
                            >
                                {effectiveRate.minStay}n
                            </span>
                        ) : (
                            <span
                                className="cal-day-no-season-mobile"
                                style={{
                                    fontSize: '0.58rem',
                                    fontWeight: 600,
                                    color: 'var(--color-text-muted)',
                                    display: 'block',
                                    lineHeight: 1.05,
                                    whiteSpace: 'normal',
                                    textAlign: 'center'
                                }}
                            >
                                Sin tarifa
                            </span>
                        )}
                    </div>
                </div>
            );
        }
        return days;
    };

    const handleDateClick = (dateStr, setting) => {
        const nextSelection = applyCalendarDateSelection(dateStr, setting);
        setSelectedDate(nextSelection.selectedDate);
        setPrice(nextSelection.price);
        setMinStay(nextSelection.minStay);
        setIsBlocked(nextSelection.isBlocked);
        setIsConfigRatesOpen(nextSelection.isConfigRatesOpen);
    };

    const handleSave = async () => {
        if (!selectedDate) return;
        setSaving(true);
        const data = {
            house_id: selectedHouse,
            date: selectedDate,
            price_override: price ? parseFloat(price) : null,
            min_stay: parseInt(minStay),
            is_blocked: isBlocked
        };
        try {
            await updateCalendarSetting(data);
        } catch (err) {
            console.error('Error al guardar ajuste de fecha:', err);
            alert('Error al guardar el ajuste: ' + (err.message || 'Error técnico'));
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async () => {
        if (!selectedDate) return;
        setSaving(true);
        await deleteCalendarSetting(selectedHouse, selectedDate);
        setPrice('');
        setMinStay('2');
        setIsBlocked(false);
        setSaving(false);
    };

    const handleBulkApply = async () => {
        if (!bulkStart || !bulkEnd) {
            alert('Por favor selecciona el rango de fechas.');
            return;
        }

        const start = new Date(bulkStart);
        const end = new Date(bulkEnd);

        if (end < start) {
            alert('La fecha de fin no puede ser anterior a la de inicio.');
            return;
        }

        const settingsToUpdate = [];
        let tempDate = new Date(start);

        while (tempDate <= end) {
            const dayOfWeek = tempDate.getDay(); // 0: Sun, 1: Mon, ..., 6: Sat
            // Adjust dayOfWeek to L=0, M=1... D=6 for our array selectedWeekdays
            const adjustedDay = dayOfWeek === 0 ? 6 : dayOfWeek - 1;

            if (selectedWeekdays[adjustedDay]) {
                settingsToUpdate.push({
                    house_id: selectedHouse,
                    date: formatLocalDate(tempDate),
                    price_override: bulkPrice ? parseFloat(bulkPrice) : null,
                    min_stay: parseInt(bulkMinStay),
                    is_blocked: bulkIsBlocked
                });
            }
            tempDate.setDate(tempDate.getDate() + 1);
        }

        if (settingsToUpdate.length === 0) {
            alert('No hay días que coincidan con la selección dentro de ese rango.');
            return;
        }

        if (window.confirm(`Vas a actualizar ${settingsToUpdate.length} días. ¿Estás seguro?`)) {
            setSaving(true);
            try {
                await updateBulkCalendarSettings(settingsToUpdate);
                alert('¡Actualización masiva completada!');
            } catch (err) {
                console.error('Error al aplicar cambios masivos:', err);
                alert('Error al aplicar cambios masivos: ' + (err.message || 'Error técnico'));
            } finally {
                setSaving(false);
            }
        }
    };

    const handleBulkDelete = async () => {
        if (!bulkStart || !bulkEnd) {
            alert('Por favor selecciona el rango de fechas.');
            return;
        }

        if (window.confirm(`¿Estás seguro de que quieres BORRAR todos los ajustes para los días seleccionados en este rango? Volverán a los valores estándar.`)) {
            setSaving(true);
            await deleteBulkCalendarSettings(selectedHouse, bulkStart, bulkEnd, selectedWeekdays);
            setSaving(false);
            alert('Ajustes borrados correctamente.');
        }
    };

    const handlePrevMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1));
    const handleNextMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1));

    const handleSaveMasterRates = async () => {
        if (!masterNight || !masterWeekly || !masterMonthly) {
            alert('Por favor, rellena todos los campos de tarifas maestras.');
            return;
        }

        try {
            setSaving(true);
            await updateHouseSettings(selectedHouse, {
                price_night: parseInt(masterNight) || 185,
                price_weekly: parseInt(masterWeekly) || 960,
                price_monthly: parseInt(masterMonthly) || 2200
            });
            alert('Tarifas maestras actualizadas correctamente.');
        } catch (error) {
            console.error('Error al guardar tarifas:', error);
            alert('Error técnico: ' + (error.message || 'Error desconocido') + '. Por favor, dímelo para que lo arregle.');
        } finally {
            setSaving(false);
        }
    };

    // Salvaguarda de estado de carga/datos para el simulador (P5-F reglas 10-14 y P7-E5A.8A)
    const isSimulatorDataIncomplete = Boolean(
        loading ||
        packageSupplementsLoading ||
        Boolean(packageSupplementsError) ||
        packageSupplementsFetchSource === null ||
        !selectedHouse ||
        !currentHouse ||
        !Array.isArray(bookings) ||
        !Array.isArray(calendarSettings) ||
        !Array.isArray(pricingSeasons) ||
        !Array.isArray(pricingSpecialPeriods)
    );

    const simulationResult = useMemo(() => {
        if (isSimulatorDataIncomplete || !simCheckIn || !simCheckOut) {
            return null;
        }
        return calculateStayPricing({
            houseId: selectedHouse,
            checkIn: simCheckIn,
            checkOut: simCheckOut,
            house: currentHouse,
            calendarSettings,
            pricingSeasons,
            pricingSpecialPeriods,
            bookings,
            defaultMinStay: 2,
            packageSupplements
        });
    }, [
        isSimulatorDataIncomplete,
        selectedHouse,
        simCheckIn,
        simCheckOut,
        currentHouse,
        calendarSettings,
        pricingSeasons,
        pricingSpecialPeriods,
        bookings,
        packageSupplements
    ]);

    const formatSimPricingMode = (mode) => {
        if (mode === 'out_of_season_daily') return 'Suma diaria orientativa (Tarifa Maestra / Ajustes)';
        if (mode === 'daily') return 'Tarifa diaria';
        if (mode === 'weekly_package') return 'Paquete semanal';
        if (mode === 'weekly_prorated') return 'Paquete semanal proporcional';
        if (mode === 'monthly_package') return 'Paquete mensual';
        if (mode === 'monthly_prorated') return 'Paquete mensual proporcional';
        if (mode === 'custom_mix') return 'Combinación óptima (paquetes + noches)';
        return 'Sin tarifa aplicable';
    };

    const formatSimReason = (reason, res) => {
        if (reason === 'INVALID_DATE_RANGE') {
            return 'El rango de fechas no es válido: la fecha de salida debe ser posterior a la de entrada.';
        }
        if (reason === 'OUT_OF_SEASON') {
            return 'Una o más noches no pertenecen a ninguna Temporada Base configurada para esta casa («Sin temporada»).';
        }
        if (reason === 'BLOCKED_DATES') {
            return 'Conflicto en datos cargados: una o más noches están cerradas manualmente en el calendario.';
        }
        if (reason === 'OCCUPIED_DATES') {
            return 'Conflicto en datos cargados: una o más noches figuran ocupadas por una reserva registrada.';
        }
        if (reason === 'MIN_STAY_NOT_MET') {
            const req = res?.minStayRequired || 2;
            const n = res?.nightsCount ?? 0;
            return `No alcanza la estancia mínima requerida en estas fechas (${req} ${req === 1 ? 'noche' : 'noches'}; seleccionadas: ${n}).`;
        }
        if (reason === 'INVALID_DAILY_PRICE') {
            return 'Alguna de las noches seleccionadas carece de un precio diario válido.';
        }
        return reason;
    };

    const formatSimNightOrigin = (night) => {
        if (!night || night.source === 'none') return 'Sin tarifa';
        if (night.source === 'master') return night.hasSeason ? 'Tarifa Base' : 'Tarifa Maestra (sin temporada)';
        if (night.source === 'manual') return night.hasSeason ? 'Ajuste manual' : 'Ajuste manual (sin temporada)';
        if (night.source === 'special') return `Periodo especial (${night.label || 'Especial'})`;
        if (night.source === 'season') return `Temporada (${night.label || 'Base'})`;
        return night.label || 'Tarifa';
    };

    return (
        <div style={{ padding: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h1 style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--color-primary)', marginBottom: '0.25rem' }}>Ajustes de Calendario</h1>
                    <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>Configura precios especiales, mínimos de estancia y bloqueos manuales.</p>
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', backgroundColor: 'var(--color-surface)', padding: '4px', borderRadius: '12px', border: '1px solid var(--color-border)' }}>
                    {houses.map(h => (
                        <button
                            key={h.id}
                            onClick={() => { setSelectedHouse(h.id); setSelectedDate(null); }}
                            style={{
                                padding: '8px 20px',
                                borderRadius: '10px',
                                border: 'none',
                                fontWeight: 700,
                                fontSize: '0.85rem',
                                cursor: 'pointer',
                                backgroundColor: selectedHouse === h.id ? 'var(--color-primary)' : 'transparent',
                                color: selectedHouse === h.id ? 'white' : 'var(--color-text-muted)',
                                transition: 'all 0.2s'
                            }}
                        >
                            {h.name}
                        </button>
                    ))}
                </div>
            </div>

            {/* CALENDAR ROW (FULL WIDTH) */}
            <div className="glass-card cal-pricing-card" style={{ padding: '1.5rem', borderRadius: '20px', marginBottom: '1.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
                        <h2 style={{ fontSize: '1.25rem', fontWeight: 800, textTransform: 'capitalize' }}>
                            {new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' }).format(currentMonth)}
                        </h2>
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <button onClick={handlePrevMonth} style={btnNavStyle}><ChevronLeft size={20} /></button>
                            <button onClick={handleNextMonth} style={btnNavStyle}><ChevronRight size={20} /></button>
                        </div>
                    </div>

                    <div className="cal-pricing-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '8px' }}>
                        {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(d => (
                            <div key={d} style={{ textAlign: 'center', fontWeight: 800, fontSize: '0.8rem', color: 'var(--color-text-muted)', paddingBottom: '10px' }}>
                                {d}
                            </div>
                        ))}
                        {renderCalendar()}
                    </div>
            </div>

            {/* SIMULADOR DE PRESUPUESTOS · SOLO CONSULTA (FASE P5-F) */}
            <div
                className="glass-card card-stay-simulator"
                style={{
                    padding: '1.25rem 1.5rem',
                    borderRadius: '20px',
                    marginBottom: '1.5rem',
                    border: '1px dashed var(--color-primary)',
                    backgroundColor: 'var(--color-surface)'
                }}
            >
                <button
                    type="button"
                    onClick={() => setIsSimulatorOpen(prev => !prev)}
                    aria-expanded={isSimulatorOpen}
                    style={{
                        width: '100%',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        margin: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        cursor: 'pointer',
                        textAlign: 'left',
                        flexWrap: 'wrap'
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                        <Calendar size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                        <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                            Simulador de presupuestos · Solo consulta
                        </span>
                        <span
                            style={{
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                padding: '3px 9px',
                                borderRadius: '20px',
                                backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                color: 'var(--color-primary)',
                                border: '1px solid rgba(46, 90, 53, 0.25)'
                            }}
                        >
                            {currentHouse?.name || selectedHouse}
                        </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                        <span>{isSimulatorOpen ? 'Ocultar simulador' : 'Abrir simulador'}</span>
                        {isSimulatorOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                    </div>
                </button>

                {isSimulatorOpen && (
                    <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
                        {/* Aviso permanente de alcance y no confirmación de disponibilidad */}
                        <div
                            style={{
                                padding: '0.75rem 1rem',
                                borderRadius: '12px',
                                backgroundColor: '#fffbeb',
                                border: '1px solid #fde68a',
                                color: '#92400e',
                                fontSize: '0.8rem',
                                lineHeight: 1.45,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.25rem'
                            }}
                        >
                            <div style={{ fontWeight: 800 }}>
                                Presupuesto orientativo con datos cargados; disponibilidad no verificada
                            </div>
                            <div style={{ fontSize: '0.76rem', color: '#b45309' }}>
                                Herramienta exclusivamente informativa para {currentHouse?.name || selectedHouse}. No bloquea fechas, no verifica el estado en vivo del servidor ni crea o confirma reservas.
                            </div>
                        </div>

                        {/* Controles de fechas */}
                        <div className="sim-controls-grid">
                            <div>
                                <label style={{ ...labelStyle, fontSize: '0.75rem', marginBottom: '6px' }}>
                                    Fecha de entrada
                                </label>
                                <input
                                    type="date"
                                    value={simCheckIn}
                                    onChange={e => setSimCheckIn(e.target.value)}
                                    style={{ ...inputStyle, padding: '0.6rem 0.75rem', fontSize: '0.9rem' }}
                                />
                            </div>
                            <div>
                                <label style={{ ...labelStyle, fontSize: '0.75rem', marginBottom: '6px' }}>
                                    Fecha de salida
                                </label>
                                <input
                                    type="date"
                                    value={simCheckOut}
                                    min={simCheckIn || undefined}
                                    onChange={e => setSimCheckOut(e.target.value)}
                                    style={{ ...inputStyle, padding: '0.6rem 0.75rem', fontSize: '0.9rem' }}
                                />
                            </div>
                            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSimCheckIn('');
                                        setSimCheckOut('');
                                    }}
                                    disabled={!simCheckIn && !simCheckOut}
                                    style={{
                                        width: '100%',
                                        padding: '0.65rem 1rem',
                                        borderRadius: '12px',
                                        border: '1px solid var(--color-border)',
                                        backgroundColor: 'white',
                                        color: 'var(--color-text)',
                                        fontWeight: 700,
                                        fontSize: '0.85rem',
                                        cursor: (!simCheckIn && !simCheckOut) ? 'not-allowed' : 'pointer',
                                        opacity: (!simCheckIn && !simCheckOut) ? 0.5 : 1,
                                        transition: 'all 0.2s'
                                    }}
                                >
                                    Limpiar fechas
                                </button>
                            </div>
                        </div>

                        {/* Resultados del simulador */}
                        {packageSupplementsError ? (
                            <div
                                style={{
                                    padding: '1rem',
                                    borderRadius: '12px',
                                    backgroundColor: '#fef2f2',
                                    border: '1px solid #fecaca',
                                    color: '#991b1b',
                                    fontSize: '0.85rem',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '0.6rem'
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontWeight: 800 }}>
                                    <AlertTriangle size={18} style={{ flexShrink: 0 }} />
                                    <span>Error al sincronizar los suplementos de paquete</span>
                                </div>
                                <div style={{ fontSize: '0.82rem', color: '#7f1d1d', lineHeight: 1.45 }}>
                                    No se puede calcular el presupuesto con garantías debido a un fallo al recuperar los suplementos de paquete: <strong>{packageSupplementsError}</strong>. Para evitar presentar un total incompleto como si fuese definitivo, el cálculo permanece bloqueado.
                                </div>
                                <div>
                                    <button
                                        type="button"
                                        onClick={() => fetchPackageSupplements()}
                                        disabled={packageSupplementsLoading}
                                        style={{
                                            padding: '0.45rem 0.9rem',
                                            borderRadius: '8px',
                                            border: '1px solid #dc2626',
                                            backgroundColor: '#fee2e2',
                                            color: '#991b1b',
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            cursor: packageSupplementsLoading ? 'not-allowed' : 'pointer'
                                        }}
                                    >
                                        {packageSupplementsLoading ? 'Reintentando...' : 'Reintentar carga de suplementos'}
                                    </button>
                                </div>
                            </div>
                        ) : isSimulatorDataIncomplete ? (
                            <div
                                style={{
                                    padding: '1rem',
                                    borderRadius: '12px',
                                    backgroundColor: '#fef2f2',
                                    border: '1px solid #fecaca',
                                    color: '#991b1b',
                                    fontSize: '0.85rem',
                                    fontWeight: 700,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.6rem'
                                }}
                            >
                                {loading || packageSupplementsLoading ? <Loader2 size={18} className="animate-spin" /> : <AlertTriangle size={18} />}
                                <span>
                                    {loading || packageSupplementsLoading
                                        ? 'Cargando datos del simulador y suplementos...'
                                        : 'No se puede verificar el presupuesto con los datos disponibles'}
                                </span>
                            </div>
                        ) : (!simCheckIn || !simCheckOut) ? (
                            <div
                                style={{
                                    padding: '1rem',
                                    borderRadius: '12px',
                                    backgroundColor: 'rgba(0, 0, 0, 0.02)',
                                    border: '1px dashed var(--color-border)',
                                    color: 'var(--color-text-muted)',
                                    fontSize: '0.85rem',
                                    textAlign: 'center'
                                }}
                            >
                                Selecciona la fecha de entrada y la fecha de salida para consultar el presupuesto orientativo de la estancia.
                            </div>
                        ) : simulationResult && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                {/* Si hay motivos de rechazo o falta precio total, mostrar advertencia y motivos en español */}
                                {(!simulationResult.isEligible || simulationResult.totalPrice === null) && (
                                    <div
                                        style={{
                                            padding: '0.9rem 1rem',
                                            borderRadius: '12px',
                                            backgroundColor: '#fef2f2',
                                            border: '1px solid #fecaca',
                                            color: '#991b1b',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.5rem'
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, fontSize: '0.85rem' }}>
                                            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                                            <span>
                                                {simulationResult.totalPrice === null
                                                    ? 'No se puede verificar el presupuesto con los datos disponibles'
                                                    : 'La estancia presenta restricciones o conflictos en los datos cargados:'}
                                            </span>
                                        </div>
                                        {simulationResult.reasons.length > 0 && (
                                            <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                                {simulationResult.reasons.map(r => (
                                                    <li key={r} style={{ fontWeight: 600 }}>
                                                        {formatSimReason(r, simulationResult)}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                )}

                                {/* KPIs principales */}
                                <div className="sim-kpi-grid">
                                    <div style={simKpiCardStyle}>
                                        <div style={simKpiLabelStyle}>Estancia</div>
                                        <div style={simKpiValueStyle}>
                                            {simulationResult.nightsCount} {simulationResult.nightsCount === 1 ? 'noche' : 'noches'}
                                        </div>
                                        <div style={simKpiSubStyle}>
                                            {formatDateSpanish(simCheckIn)} → {formatDateSpanish(simCheckOut)}
                                        </div>
                                    </div>

                                    <div style={simKpiCardStyle}>
                                        <div style={simKpiLabelStyle}>Mínimo requerido</div>
                                        <div style={simKpiValueStyle}>
                                            {simulationResult.minStayRequired > 0 && simulationResult.breakdown?.nights?.some(n => n.hasSeason)
                                                ? `${simulationResult.minStayRequired} ${simulationResult.minStayRequired === 1 ? 'noche' : 'noches'}`
                                                : '—'}
                                        </div>
                                        <div style={simKpiSubStyle}>
                                            {simulationResult.minStayRequired > 0 && simulationResult.breakdown?.nights?.some(n => n.hasSeason)
                                                ? (simulationResult.nightsCount >= simulationResult.minStayRequired
                                                    ? 'Cumple estancia mínima'
                                                    : 'Inferior al mínimo exigido')
                                                : 'Sin temporada activa'}
                                        </div>
                                    </div>

                                    <div style={simKpiCardStyle}>
                                        <div style={simKpiLabelStyle}>Presupuesto orientativo</div>
                                        <div
                                            style={{
                                                ...simKpiValueStyle,
                                                color: simulationResult.isEligible && simulationResult.totalPrice !== null
                                                    ? 'var(--color-primary)'
                                                    : 'var(--color-text-muted)'
                                            }}
                                        >
                                            {simulationResult.totalPrice !== null
                                                ? formatPrice(simulationResult.totalPrice)
                                                : '—'}
                                        </div>
                                        <div style={simKpiSubStyle}>
                                            {simulationResult.totalPrice !== null
                                                ? (simulationResult.isEligible
                                                    ? 'Orientativo · Disponibilidad no verificada'
                                                    : 'Importe orientativo con conflictos detectados')
                                                : 'No se puede verificar con los datos disponibles'}
                                        </div>
                                    </div>

                                    <div style={simKpiCardStyle}>
                                        <div style={simKpiLabelStyle}>Método de cálculo</div>
                                        <div style={{ ...simKpiValueStyle, fontSize: '0.92rem' }}>
                                            {formatSimPricingMode(simulationResult.pricingMethod)}
                                        </div>
                                        {simulationResult.totalPrice !== null &&
                                            simulationResult.breakdown?.dailySum !== null &&
                                            simulationResult.breakdown.dailySum > simulationResult.totalPrice ? (
                                            <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#16a34a', marginTop: '2px' }}>
                                                Ahorro: -{formatPrice(Number((simulationResult.breakdown.dailySum - simulationResult.totalPrice).toFixed(2)))} vs suma diaria ({formatPrice(simulationResult.breakdown.dailySum)})
                                            </div>
                                        ) : (
                                            <div style={simKpiSubStyle}>
                                                {simulationResult.breakdown?.dailySum !== null
                                                    ? `Suma diaria base: ${formatPrice(simulationResult.breakdown.dailySum)}`
                                                    : 'Sin suma diaria completa'}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Desglose de paquetes y noches */}
                                {simulationResult.totalPrice !== null && (() => {
                                    const pkg = simulationResult.breakdown?.packageBreakdown;
                                    return (
                                        <div
                                            style={{
                                                padding: '0.9rem 1rem',
                                                borderRadius: '14px',
                                                backgroundColor: 'white',
                                                border: '1px solid var(--color-border)',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: '0.5rem',
                                                fontSize: '0.82rem'
                                            }}
                                        >
                                            <div style={{ fontWeight: 800, color: 'var(--color-text)', fontSize: '0.85rem' }}>
                                                {pkg ? 'Desglose de paquete y tarifas' : 'Desglose de tarifas diarias'}
                                            </div>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1.5rem', color: 'var(--color-text)' }}>
                                                {pkg ? (
                                                    <>
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Tipo de paquete: </span>
                                                            <strong>{pkg.packageType === 'monthly' ? 'Mensual' : 'Semanal'}</strong>
                                                        </div>
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Precio base paquete: </span>
                                                            <strong>{formatPrice(pkg.basePackagePrice)}</strong>
                                                        </div>
                                                        {pkg.supplementTotal > 0 && (
                                                            <div>
                                                                <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Suplementos: </span>
                                                                <strong style={{ color: '#b45309' }}>+{formatPrice(pkg.supplementTotal)}</strong>
                                                            </div>
                                                        )}
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Precio total final: </span>
                                                            <strong style={{ color: 'var(--color-primary)', fontSize: '0.95rem' }}>{formatPrice(simulationResult.totalPrice)}</strong>
                                                        </div>
                                                        {pkg.description && (
                                                            <div style={{ width: '100%' }}>
                                                                <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Detalle: </span>
                                                                <strong>{pkg.description}</strong>
                                                            </div>
                                                        )}
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Suma diaria comparativa: </span>
                                                            <strong>{formatPrice(simulationResult.breakdown.dailySum)}</strong>
                                                        </div>
                                                    </>
                                                ) : (
                                                    <>
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Modalidad: </span>
                                                            <strong>Suma diaria por noches</strong>
                                                        </div>
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Noches individuales: </span>
                                                            <strong>{simulationResult.nightsCount}</strong>
                                                        </div>
                                                        <div>
                                                            <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Suma diaria total: </span>
                                                            <strong>{formatPrice(simulationResult.totalPrice)}</strong>
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                            {pkg && Array.isArray(pkg.supplements) && pkg.supplements.length > 0 && (
                                                <div style={{ marginTop: '0.35rem', paddingTop: '0.45rem', borderTop: '1px dashed var(--color-border)' }}>
                                                    <div style={{ fontWeight: 700, fontSize: '0.78rem', color: 'var(--color-text)', marginBottom: '0.2rem' }}>
                                                        Suplementos aplicados en el periodo:
                                                    </div>
                                                    <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.76rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                                        {pkg.supplements.map((s, idx) => (
                                                            <li key={idx}>
                                                                <strong>{s.date}</strong> — {s.name}: <span style={{ color: '#b45309', fontWeight: 700 }}>+{formatPrice(s.amount)}</span> <span style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem' }}>({s.applies_to === 'both' ? 'Semanal y Mensual' : s.applies_to === 'monthly' ? 'Solo Mensual' : 'Solo Semanal'})</span>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}

                                {/* Detalle noche a noche */}
                                {simulationResult.breakdown?.nights?.length > 0 && (
                                    <div
                                        style={{
                                            padding: '0.9rem 1rem',
                                            borderRadius: '14px',
                                            backgroundColor: 'white',
                                            border: '1px solid var(--color-border)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.6rem'
                                        }}
                                    >
                                        <div style={{ fontWeight: 800, color: 'var(--color-text)', fontSize: '0.85rem' }}>
                                            Detalle diario ({simulationResult.breakdown.nights.length} {simulationResult.breakdown.nights.length === 1 ? 'noche' : 'noches'})
                                        </div>
                                        <div className="sim-nights-list">
                                            {simulationResult.breakdown.nights.map(n => {
                                                const hasConflict = !n.hasSeason || n.isBlocked || n.isOccupied || n.price === null;
                                                return (
                                                    <div
                                                        key={n.date}
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'space-between',
                                                            flexWrap: 'wrap',
                                                            gap: '0.5rem',
                                                            padding: '0.5rem 0.7rem',
                                                            borderRadius: '10px',
                                                            backgroundColor: hasConflict ? '#fef2f2' : 'var(--color-surface)',
                                                            border: `1px solid ${hasConflict ? '#fecaca' : 'var(--color-border-light)'}`,
                                                            fontSize: '0.8rem'
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                                            <strong style={{ color: 'var(--color-text)' }}>
                                                                {formatDateSpanish(n.date)}
                                                            </strong>
                                                            <span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', fontWeight: 600 }}>
                                                                {formatSimNightOrigin(n)}
                                                            </span>
                                                            {n.hasSeason && n.minStay !== null && (
                                                                <span style={{ color: '#4f46e5', fontSize: '0.72rem', fontWeight: 600 }}>
                                                                    (mín. {n.minStay}n)
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                                            {!n.hasSeason && (
                                                                <span style={simConflictBadgeStyle}>Sin temporada</span>
                                                            )}
                                                            {n.isBlocked && (
                                                                <span style={simConflictBadgeStyle}>Bloqueado manual</span>
                                                            )}
                                                            {n.isOccupied && (
                                                                <span style={simConflictBadgeStyle}>Ocupado en datos cargados</span>
                                                            )}
                                                            <strong style={{ color: hasConflict ? '#991b1b' : 'var(--color-text)', fontSize: '0.85rem' }}>
                                                                {n.hasSeason && n.price !== null ? formatPrice(n.price) : 'Sin tarifa'}
                                                            </strong>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* MANAGEMENT ZONE (FULL-WIDTH COLLAPSIBLE SECTIONS — P7-C8B) */}
            <div className="settings-management-grid">
                {/* 2. TEMPORADAS BASE CARD (CRUD) */}
                <div
                    className="card-base-seasons glass-card"
                    style={{
                        padding: '1.25rem 1.5rem',
                        borderRadius: '20px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'var(--color-surface)',
                        width: '100%'
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setIsBaseSeasonsOpen(prev => !prev)}
                        aria-expanded={isBaseSeasonsOpen}
                        style={{
                            width: '100%',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                            flexWrap: 'wrap'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <Calendar size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                Temporadas Base
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    padding: '3px 9px',
                                    borderRadius: '20px',
                                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                    color: 'var(--color-primary)',
                                    border: '1px solid rgba(46, 90, 53, 0.25)'
                                }}
                            >
                                {currentHouse?.name || selectedHouse}
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                            <span>{isBaseSeasonsOpen ? 'Ocultar sección' : 'Abrir sección'}</span>
                            {isBaseSeasonsOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                    </button>

                    {isBaseSeasonsOpen && (
                        <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', width: '100%' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                                    Gestión de temporadas ordinarias para {currentHouse?.name || selectedHouse}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                {adminAuthStatus === 'checking' && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                                        <Loader2 size={14} className="animate-spin" />
                                        <span>Comprobando permisos...</span>
                                    </div>
                                )}
                                {adminAuthStatus === 'unauthenticated' && (
                                    <button
                                        type="button"
                                        onClick={() => setIsAdminAuthModalOpen(true)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.4rem',
                                            padding: '0.45rem 0.85rem',
                                            backgroundColor: 'white',
                                            color: 'var(--color-primary)',
                                            border: '1px solid var(--color-primary)',
                                            borderRadius: '10px',
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            cursor: 'pointer'
                                        }}
                                    >
                                        <ShieldCheck size={16} />
                                        Identificarse como administrador
                                    </button>
                                )}
                                {adminAuthStatus === 'authorized' && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                                        <span style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.35rem',
                                            padding: '0.25rem 0.6rem',
                                            backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                            color: 'var(--color-primary)',
                                            borderRadius: '12px',
                                            fontSize: '0.75rem',
                                            fontWeight: 700
                                        }}>
                                            Modo admin activo
                                        </span>
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                await signOut();
                                                setAdminAuthStatus('unauthenticated');
                                            }}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: 'var(--color-text-muted)',
                                                fontSize: '0.75rem',
                                                cursor: 'pointer',
                                                textDecoration: 'underline'
                                            }}
                                        >
                                            Cerrar sesión admin
                                        </button>
                                        {!isSeasonFormOpen && (
                                            <button
                                                type="button"
                                                onClick={handleStartNewSeason}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '0.4rem',
                                                    padding: '0.45rem 0.85rem',
                                                    backgroundColor: 'var(--color-primary)',
                                                    color: 'white',
                                                    border: 'none',
                                                    borderRadius: '10px',
                                                    fontSize: '0.8rem',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    transition: 'all 0.2s'
                                                }}
                                            >
                                                <Plus size={16} />
                                                Nueva temporada
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Banner para estado FORBIDDEN */}
                        {adminAuthStatus === 'forbidden' && (
                            <div style={{
                                padding: '0.75rem 1rem',
                                marginBottom: '1rem',
                                backgroundColor: '#fef2f2',
                                border: '1px solid #fecaca',
                                borderRadius: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '0.75rem',
                                flexWrap: 'wrap'
                            }}>
                                <span style={{ fontSize: '0.8rem', color: '#991b1b', fontWeight: 600 }}>
                                    {adminAuthError || 'Tu usuario no dispone de permisos para modificar tarifas.'}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setIsAdminAuthModalOpen(true)}
                                    style={{
                                        background: 'none',
                                        border: '1px solid #991b1b',
                                        color: '#991b1b',
                                        padding: '0.35rem 0.75rem',
                                        borderRadius: '8px',
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                    }}
                                >
                                    Identificarse con otra cuenta
                                </button>
                            </div>
                        )}

                        {/* Banner para estado ERROR */}
                        {adminAuthStatus === 'error' && (
                            <div style={{
                                padding: '0.75rem 1rem',
                                marginBottom: '1rem',
                                backgroundColor: '#fefce8',
                                border: '1px solid #fef08a',
                                borderRadius: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '0.75rem',
                                flexWrap: 'wrap'
                            }}>
                                <span style={{ fontSize: '0.8rem', color: '#854d0e', fontWeight: 600 }}>
                                    {adminAuthError || 'No se ha podido comprobar la autorización.'}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => checkAdminAuthorization(session)}
                                    style={{
                                        background: 'none',
                                        border: '1px solid #854d0e',
                                        color: '#854d0e',
                                        padding: '0.35rem 0.75rem',
                                        borderRadius: '8px',
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                    }}
                                >
                                    Reintentar
                                </button>
                            </div>
                        )}

                        {/* Formulario Inline Crear/Editar */}
                        {isSeasonFormOpen && (
                            <div style={{
                                marginBottom: '1.25rem',
                                padding: '1.25rem',
                                backgroundColor: 'white',
                                borderRadius: '16px',
                                border: '2px solid var(--color-primary)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '1rem',
                                boxShadow: '0 4px 16px rgba(0,0,0,0.06)'
                            }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--color-border-light)', paddingBottom: '0.5rem' }}>
                                    <h4 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                        {editingSeasonId ? 'Editar Temporada' : 'Nueva Temporada Base'}
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={handleCancelSeasonForm}
                                        disabled={seasonSaving}
                                        style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', padding: '4px' }}
                                    >
                                        <X size={18} />
                                    </button>
                                </div>

                                <div>
                                    <label style={{ ...labelStyle, fontSize: '0.75rem' }}>Nombre de la temporada</label>
                                    <input
                                        type="text"
                                        value={seasonForm.name}
                                        onChange={e => setSeasonForm(prev => ({ ...prev, name: e.target.value }))}
                                        placeholder="Ej: Temporada 2026-2027"
                                        style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                        disabled={seasonSaving}
                                    />
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}>Fecha inicio</label>
                                        <input
                                            type="date"
                                            value={seasonForm.start_date}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, start_date: e.target.value }))}
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}>Fecha fin</label>
                                        <input
                                            type="date"
                                            value={seasonForm.end_date}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, end_date: e.target.value }))}
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.75rem' }}>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}><Euro size={12} /> Dom–Jue (€)</label>
                                        <input
                                            type="number"
                                            min="0.01"
                                            step="any"
                                            value={seasonForm.price_weekday}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, price_weekday: e.target.value }))}
                                            placeholder="Ej: 190"
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}><Euro size={12} /> Vie–Sáb (€)</label>
                                        <input
                                            type="number"
                                            min="0.01"
                                            step="any"
                                            value={seasonForm.price_weekend}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, price_weekend: e.target.value }))}
                                            placeholder="Ej: 220"
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}><Clock size={12} /> Estancia mín. (noches)</label>
                                        <input
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={seasonForm.min_stay}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, min_stay: e.target.value }))}
                                            placeholder="2"
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}>Oferta 6 noches (€)</label>
                                        <input
                                            type="number"
                                            min="0.01"
                                            step="any"
                                            value={seasonForm.price_weekly}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, price_weekly: e.target.value }))}
                                            placeholder="Ej: 1300"
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.75rem' }}>Oferta 28 noches (€)</label>
                                        <input
                                            type="number"
                                            min="0.01"
                                            step="any"
                                            value={seasonForm.price_monthly}
                                            onChange={e => setSeasonForm(prev => ({ ...prev, price_monthly: e.target.value }))}
                                            placeholder="Ej: 3800"
                                            style={{ ...inputStyle, padding: '0.55rem 0.75rem' }}
                                            disabled={seasonSaving}
                                        />
                                    </div>
                                </div>

                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                        <button
                                            type="button"
                                            onClick={handleSaveSeason}
                                            disabled={seasonSaving || !secureSeasonWritesEnabled}
                                            style={{
                                                flex: 1,
                                                minWidth: '140px',
                                                padding: '0.75rem',
                                                backgroundColor: 'var(--color-primary)',
                                                color: 'white',
                                                border: 'none',
                                                borderRadius: '12px',
                                                fontWeight: 800,
                                                fontSize: '0.85rem',
                                                cursor: (!secureSeasonWritesEnabled || seasonSaving) ? 'not-allowed' : 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                gap: '0.4rem',
                                                opacity: (!secureSeasonWritesEnabled || seasonSaving) ? 0.6 : 1
                                            }}
                                        >
                                            <Save size={16} />
                                            {seasonSaving ? 'Guardando...' : (editingSeasonId ? 'Guardar Cambios' : 'Crear Temporada')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleCancelSeasonForm}
                                            disabled={seasonSaving}
                                            style={{
                                                padding: '0.75rem 1.25rem',
                                                backgroundColor: 'transparent',
                                                color: 'var(--color-text-muted)',
                                                border: '1px solid var(--color-border)',
                                                borderRadius: '12px',
                                                fontWeight: 700,
                                                fontSize: '0.85rem',
                                                cursor: 'pointer'
                                            }}
                                        >
                                            Cancelar
                                        </button>
                                    </div>

                                </div>
                            </div>
                        )}

                        {(() => {
                            const todayStr = formatLocalDate(new Date());
                            const houseSeasons = (pricingSeasons || []).filter(s => s.house_id === selectedHouse);
                            const currentSeason = houseSeasons.find(s => s.start_date <= todayStr && s.end_date >= todayStr);
                            const futureSeasons = houseSeasons
                                .filter(s => s.start_date > todayStr)
                                .sort((a, b) => a.start_date.localeCompare(b.start_date));
                            const historicalSeasons = houseSeasons
                                .filter(s => s.end_date < todayStr)
                                .sort((a, b) => b.start_date.localeCompare(a.start_date));
                            const activeSeasons = [...(currentSeason ? [currentSeason] : []), ...futureSeasons];

                            const getSeasonBadge = (season) => {
                                if (season.start_date <= todayStr && season.end_date >= todayStr) {
                                    return { label: 'En vigor', bg: 'rgba(34, 197, 94, 0.1)', color: '#16a34a', border: 'rgba(34, 197, 94, 0.3)' };
                                }
                                if (season.start_date > todayStr) {
                                    return { label: 'Próxima', bg: 'rgba(59, 130, 246, 0.1)', color: '#2563eb', border: 'rgba(59, 130, 246, 0.3)' };
                                }
                                return { label: 'Histórica', bg: 'rgba(107, 114, 128, 0.1)', color: '#4b5563', border: 'rgba(107, 114, 128, 0.3)' };
                            };

                            const renderCard = (season, isHist = false) => {
                                const badge = getSeasonBadge(season);
                                const isDeleting = deletingSeasonId === season.id;
                                return (
                                    <div
                                        key={season.id}
                                        style={{
                                            backgroundColor: isHist ? 'rgba(0, 0, 0, 0.02)' : 'white',
                                            borderRadius: '16px',
                                            border: `1px solid ${isHist ? 'var(--color-border-light)' : 'var(--color-border)'}`,
                                            padding: '1.1rem',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.75rem',
                                            opacity: isHist ? 0.85 : 1
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--color-text)' }}>
                                                {season.name}
                                            </div>
                                            <span
                                                style={{
                                                    fontSize: '0.7rem',
                                                    fontWeight: 800,
                                                    padding: '3px 8px',
                                                    borderRadius: '20px',
                                                    backgroundColor: badge.bg,
                                                    color: badge.color,
                                                    border: `1px solid ${badge.border}`
                                                }}
                                            >
                                                {badge.label}
                                            </span>
                                        </div>

                                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                                            {formatDateSpanish(season.start_date)} → {formatDateSpanish(season.end_date)}
                                        </div>

                                        <div style={{
                                            display: 'grid',
                                            gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                                            gap: '0.5rem',
                                            padding: '0.75rem',
                                            backgroundColor: 'rgba(0, 0, 0, 0.02)',
                                            borderRadius: '12px'
                                        }}>
                                            <div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Dom–Jue</div>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-text)' }}>{season.price_weekday} €</div>
                                            </div>
                                            <div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Vie–Sáb</div>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-primary)' }}>{season.price_weekend} €</div>
                                            </div>
                                            <div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Estancia mín.</div>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-text)' }}>
                                                    {season.min_stay} {season.min_stay === 1 ? 'noche' : 'noches'}
                                                </div>
                                            </div>
                                            <div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Oferta 6 noches</div>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-text)' }}>{season.price_weekly} €</div>
                                            </div>
                                            <div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Oferta 28 noches</div>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--color-text)' }}>{season.price_monthly} €</div>
                                            </div>
                                        </div>

                                        {/* Botones de acción Editar y Eliminar */}
                                        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.25rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (adminAuthStatus === 'authorized') {
                                                        handleStartEditSeason(season);
                                                    } else {
                                                        setIsAdminAuthModalOpen(true);
                                                    }
                                                }}
                                                disabled={seasonSaving || isDeleting}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '0.35rem',
                                                    padding: '0.4rem 0.75rem',
                                                    backgroundColor: 'transparent',
                                                    color: 'var(--color-primary)',
                                                    border: '1px solid var(--color-primary)',
                                                    borderRadius: '8px',
                                                    fontSize: '0.75rem',
                                                    fontWeight: 700,
                                                    cursor: (seasonSaving || isDeleting) ? 'not-allowed' : 'pointer',
                                                    transition: 'all 0.2s',
                                                    opacity: (seasonSaving || isDeleting) ? 0.5 : 1
                                                }}
                                            >
                                                <Edit2 size={13} />
                                                Editar
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDeleteSeason(season)}
                                                disabled={seasonSaving || isDeleting || !secureSeasonWritesEnabled}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '0.35rem',
                                                    padding: '0.4rem 0.75rem',
                                                    backgroundColor: 'transparent',
                                                    color: '#ef4444',
                                                    border: '1px solid rgba(239, 68, 68, 0.3)',
                                                    borderRadius: '8px',
                                                    fontSize: '0.75rem',
                                                    fontWeight: 700,
                                                    cursor: (!secureSeasonWritesEnabled || seasonSaving || isDeleting) ? 'not-allowed' : 'pointer',
                                                    transition: 'all 0.2s',
                                                    opacity: (!secureSeasonWritesEnabled || seasonSaving || isDeleting) ? 0.5 : 1
                                                }}
                                            >
                                                <Trash2 size={13} />
                                                {isDeleting ? 'Eliminando...' : 'Eliminar'}
                                            </button>
                                        </div>
                                    </div>
                                );
                            };

                            if (houseSeasons.length === 0) {
                                return (
                                    <div style={{ textAlign: 'center', padding: '1.5rem 1rem', backgroundColor: 'rgba(0, 0, 0, 0.02)', borderRadius: '14px', border: '1px dashed var(--color-border)' }}>
                                        <p style={{ fontWeight: 700, color: 'var(--color-text)', marginBottom: '0.4rem', fontSize: '0.9rem' }}>
                                            Todavía no hay temporadas base configuradas para esta casa.
                                        </p>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', margin: 0 }}>
                                            Por ahora se siguen utilizando las Tarifas Maestras como precios de respaldo.
                                        </p>
                                    </div>
                                );
                            }

                            return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                    {activeSeasons.map(s => renderCard(s, false))}

                                    {historicalSeasons.length > 0 && (
                                        <div style={{ marginTop: '0.5rem', borderTop: '1px solid var(--color-border-light)', paddingTop: '0.75rem' }}>
                                            <button
                                                type="button"
                                                onClick={() => setShowHistoricalSeasons(!showHistoricalSeasons)}
                                                style={{
                                                    background: 'none',
                                                    border: 'none',
                                                    color: 'var(--color-primary)',
                                                    fontSize: '0.85rem',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '0.4rem',
                                                    padding: '0.4rem 0'
                                                }}
                                            >
                                                {showHistoricalSeasons ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                                {showHistoricalSeasons
                                                    ? 'Ocultar temporadas anteriores'
                                                    : `Ver temporadas anteriores (${historicalSeasons.length})`
                                                }
                                            </button>
                                            {showHistoricalSeasons && (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' , marginTop: '0.75rem' }}>
                                                    {historicalSeasons.map(s => renderCard(s, true))}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })()}
                        </div>
                    )}
                </div>

                {/* 3. PERIODOS ESPECIALES CARD (CRUD) */}
                <div
                    className="card-special-periods glass-card"
                    style={{
                        padding: '1.25rem 1.5rem',
                        borderRadius: '20px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'var(--color-surface)',
                        width: '100%'
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setIsSpecialPeriodsOpen(prev => !prev)}
                        aria-expanded={isSpecialPeriodsOpen}
                        style={{
                            width: '100%',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                            flexWrap: 'wrap'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <Sparkles size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                Periodos Especiales
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    padding: '3px 9px',
                                    borderRadius: '20px',
                                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                    color: 'var(--color-primary)',
                                    border: '1px solid rgba(46, 90, 53, 0.25)'
                                }}
                            >
                                {currentHouse?.name || selectedHouse}
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                            <span>{isSpecialPeriodsOpen ? 'Ocultar sección' : 'Abrir sección'}</span>
                            {isSpecialPeriodsOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                    </button>

                    {isSpecialPeriodsOpen && (
                        <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', width: '100%' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                                    Gestión de puentes, festivos y tarifas diarias especiales para {currentHouse?.name || selectedHouse}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                            {adminAuthStatus === 'checking' && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                                    <Loader2 size={14} className="animate-spin" />
                                    <span>Comprobando permisos...</span>
                                </div>
                            )}
                            {adminAuthStatus === 'unauthenticated' && (
                                <button
                                    type="button"
                                    onClick={() => setIsAdminAuthModalOpen(true)}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.4rem',
                                        padding: '0.45rem 0.85rem',
                                        backgroundColor: 'white',
                                        color: 'var(--color-primary)',
                                        border: '1px solid var(--color-primary)',
                                        borderRadius: '10px',
                                        fontSize: '0.8rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                    }}
                                >
                                    <ShieldCheck size={16} />
                                    Identificarse como administrador
                                </button>
                            )}
                            {adminAuthStatus === 'authorized' && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                                    <span style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '0.35rem',
                                        padding: '0.25rem 0.6rem',
                                        backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                        color: 'var(--color-primary)',
                                        borderRadius: '12px',
                                        fontSize: '0.75rem',
                                        fontWeight: 700
                                    }}>
                                        Modo admin activo
                                    </span>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await signOut();
                                            setAdminAuthStatus('unauthenticated');
                                        }}
                                        style={{
                                            background: 'none',
                                            border: 'none',
                                            color: 'var(--color-text-muted)',
                                            fontSize: '0.75rem',
                                            cursor: 'pointer',
                                            textDecoration: 'underline'
                                        }}
                                    >
                                        Cerrar sesión admin
                                    </button>
                                    {!isSpecialPeriodFormOpen && (
                                        <button
                                            type="button"
                                            onClick={handleStartNewSpecialPeriod}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '0.4rem',
                                                padding: '0.45rem 0.85rem',
                                                backgroundColor: 'var(--color-primary)',
                                                color: 'white',
                                                border: 'none',
                                                borderRadius: '10px',
                                                fontSize: '0.8rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                transition: 'all 0.2s'
                                            }}
                                        >
                                            <Plus size={16} />
                                            Nuevo periodo
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Banner para estado FORBIDDEN */}
                    {adminAuthStatus === 'forbidden' && (
                        <div style={{
                            padding: '0.75rem 1rem',
                            marginBottom: '1rem',
                            backgroundColor: '#fef2f2',
                            border: '1px solid #fecaca',
                            borderRadius: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            flexWrap: 'wrap'
                        }}>
                            <span style={{ fontSize: '0.8rem', color: '#991b1b', fontWeight: 600 }}>
                                {adminAuthError || 'Tu usuario no dispone de permisos para modificar tarifas.'}
                            </span>
                            <button
                                type="button"
                                onClick={() => setIsAdminAuthModalOpen(true)}
                                style={{
                                    background: 'none',
                                    border: '1px solid #991b1b',
                                    color: '#991b1b',
                                    padding: '0.35rem 0.75rem',
                                    borderRadius: '8px',
                                    fontSize: '0.75rem',
                                    fontWeight: 700,
                                    cursor: 'pointer'
                                }}
                            >
                                Identificarse con otra cuenta
                            </button>
                        </div>
                    )}

                    {/* Banner para estado ERROR */}
                    {adminAuthStatus === 'error' && (
                        <div style={{
                            padding: '0.75rem 1rem',
                            marginBottom: '1rem',
                            backgroundColor: '#fefce8',
                            border: '1px solid #fef08a',
                            borderRadius: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            flexWrap: 'wrap'
                        }}>
                            <span style={{ fontSize: '0.8rem', color: '#854d0e', fontWeight: 600 }}>
                                {adminAuthError || 'No se ha podido comprobar la autorización.'}
                            </span>
                            <button
                                type="button"
                                onClick={() => checkAdminAuthorization(session)}
                                style={{
                                    background: 'none',
                                    border: '1px solid #854d0e',
                                    color: '#854d0e',
                                    padding: '0.35rem 0.75rem',
                                    borderRadius: '8px',
                                    fontSize: '0.75rem',
                                    fontWeight: 700,
                                    cursor: 'pointer'
                                }}
                            >
                                Reintentar
                            </button>
                        </div>
                    )}

                    {/* Formulario Inline Compacto Crear/Editar (P7-C6 + P7-C9B + P7-D4 Herencia Independiente) */}
                    {isSpecialPeriodFormOpen && (() => {
                        const periodDates = generateSpecialPeriodDates(specialPeriodForm.start_date, specialPeriodForm.end_date);
                        const hasCustomDays = hasCustomizedSpecialDailyRates(
                            specialPeriodForm.daily_rates,
                            specialPeriodForm.price_per_night,
                            specialPeriodForm.min_stay
                        );
                        const manualOverridesSummary = getSpecialPeriodManualOverridesSummary({
                            startDate: specialPeriodForm.start_date,
                            endDate: specialPeriodForm.end_date,
                            houseId: selectedHouse,
                            calendarSettings
                        });

                        return (
                            <div style={{
                                marginBottom: '1rem',
                                padding: '0.9rem 1rem',
                                backgroundColor: 'white',
                                borderRadius: '14px',
                                border: '2px solid var(--color-primary)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.75rem',
                                boxShadow: '0 4px 16px rgba(0,0,0,0.06)'
                            }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--color-border-light)', paddingBottom: '0.4rem' }}>
                                    <h4 style={{ margin: 0, fontSize: '0.88rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                        {editingSpecialPeriodId ? 'Editar Periodo Especial' : 'Nuevo Periodo Especial'}
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={handleCancelSpecialPeriodForm}
                                        disabled={specialPeriodSaving}
                                        style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', padding: '2px' }}
                                    >
                                        <X size={17} />
                                    </button>
                                </div>

                                {/* Fila superior compacta: Nombre + Fecha inicio + Fecha fin en una misma fila en PC */}
                                <div className="sp-compact-top-grid">
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.7rem', marginBottom: '4px' }}>Nombre del periodo especial</label>
                                        <input
                                            type="text"
                                            value={specialPeriodForm.name}
                                            onChange={e => setSpecialPeriodForm(prev => ({ ...prev, name: e.target.value }))}
                                            placeholder="Ej: Agosto 2027, Navidad 2027, Semana Santa..."
                                            style={{ ...inputStyle, padding: '0.42rem 0.65rem', fontSize: '0.88rem' }}
                                            disabled={specialPeriodSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.7rem', marginBottom: '4px' }}>Fecha inicio</label>
                                        <input
                                            type="date"
                                            value={specialPeriodForm.start_date}
                                            onChange={e => handleSpecialPeriodDateChange('start_date', e.target.value)}
                                            style={{ ...inputStyle, padding: '0.42rem 0.65rem', fontSize: '0.88rem' }}
                                            disabled={specialPeriodSaving}
                                        />
                                    </div>
                                    <div>
                                        <label style={{ ...labelStyle, fontSize: '0.7rem', marginBottom: '4px' }}>Fecha fin</label>
                                        <input
                                            type="date"
                                            value={specialPeriodForm.end_date}
                                            onChange={e => handleSpecialPeriodDateChange('end_date', e.target.value)}
                                            style={{ ...inputStyle, padding: '0.42rem 0.65rem', fontSize: '0.88rem' }}
                                            disabled={specialPeriodSaving}
                                        />
                                    </div>
                                </div>

                                {/* Cabecera integrada de valores comunes + Tabla horizontal de configuración diaria */}
                                <div style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '0.55rem',
                                    padding: '0.7rem 0.8rem',
                                    backgroundColor: 'var(--color-surface)',
                                    borderRadius: '12px',
                                    border: '1px solid var(--color-border)'
                                }}>
                                    <div className="sp-common-toolbar">
                                        <div style={{ minWidth: '180px', flex: '1 1 220px' }}>
                                            <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--color-text)' }}>
                                                {periodDates.length > 0
                                                    ? `Tarifas y estancia mínima por día (${periodDates.length} ${periodDates.length === 1 ? 'día' : 'días'})`
                                                    : 'Valores comunes y tarifas por día'}
                                            </div>
                                            <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)' }}>
                                                Deja vacío el precio o la estancia mínima para <strong style={{ color: '#0369a1' }}>heredar de Temporada Base</strong> (Dom–Jue / Vie–Sáb) o Tarifa Maestra. Se destacan <strong style={{ color: '#b45309' }}>viernes y sábados</strong> y festivos.
                                            </div>
                                        </div>

                                        <div className="sp-common-controls">
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                                <label style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                                    <Euro size={12} /> Precio común (€)
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0.01"
                                                    step="any"
                                                    value={specialPeriodForm.price_per_night}
                                                    onChange={e => handleSpecialPeriodCommonChange('price_per_night', e.target.value)}
                                                    placeholder="Heredar"
                                                    title="Dejar vacío para heredar el precio de Temporada Base (Dom–Jue / Vie–Sáb) o Tarifa Maestra"
                                                    disabled={specialPeriodSaving}
                                                    style={{
                                                        width: '92px',
                                                        padding: '0.34rem 0.5rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.8rem',
                                                        fontWeight: 700,
                                                        backgroundColor: 'white',
                                                        color: 'var(--color-text)'
                                                    }}
                                                />
                                            </div>

                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                                <label style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                                    <Clock size={12} /> Estancia mín.
                                                </label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    step="1"
                                                    value={specialPeriodForm.min_stay}
                                                    onChange={e => handleSpecialPeriodCommonChange('min_stay', e.target.value)}
                                                    placeholder="Heredar"
                                                    title="Dejar vacía para heredar la estancia mínima de Temporada Base"
                                                    disabled={specialPeriodSaving}
                                                    style={{
                                                        width: '82px',
                                                        padding: '0.34rem 0.45rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.8rem',
                                                        fontWeight: 700,
                                                        backgroundColor: 'white',
                                                        color: 'var(--color-text)'
                                                    }}
                                                />
                                            </div>

                                            <button
                                                type="button"
                                                onClick={handleApplyCommonValuesToAllSpecialDays}
                                                disabled={specialPeriodSaving || periodDates.length === 0}
                                                style={{
                                                    padding: '0.38rem 0.7rem',
                                                    backgroundColor: 'white',
                                                    color: 'var(--color-primary)',
                                                    border: '1px solid var(--color-primary)',
                                                    borderRadius: '8px',
                                                    fontSize: '0.72rem',
                                                    fontWeight: 700,
                                                    whiteSpace: 'nowrap',
                                                    cursor: (specialPeriodSaving || periodDates.length === 0) ? 'not-allowed' : 'pointer',
                                                    opacity: (specialPeriodSaving || periodDates.length === 0) ? 0.55 : 1
                                                }}
                                            >
                                                Aplicar valores comunes a todos los días
                                            </button>
                                        </div>
                                    </div>

                                    {manualOverridesSummary.count > 0 && (
                                        <div style={{
                                            padding: '0.45rem 0.65rem',
                                            borderRadius: '8px',
                                            backgroundColor: '#fffbeb',
                                            border: '1px solid #fde68a',
                                            color: '#92400e',
                                            fontSize: '0.72rem',
                                            fontWeight: 700,
                                            lineHeight: 1.35
                                        }}>
                                            ⚠️ {manualOverridesSummary.message}
                                        </div>
                                    )}

                                    {periodDates.length > 0 ? (
                                        <>
                                            {(() => {
                                        const dateRows = splitSpecialPeriodDaysIntoRows(periodDates, specialPeriodGridCols);
                                        return (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                                {dateRows.map((rowDates, rowIndex) => {
                                                    const isMultiRow = dateRows.length > 1;
                                                    const firstMeta = getSpecialDayMeta(rowDates[0]);
                                                    const lastMeta = getSpecialDayMeta(rowDates[rowDates.length - 1]);
                                                    return (
                                                        <div
                                                            key={`period-table-row-${rowIndex}-${rowDates[0]}`}
                                                            style={{
                                                                borderRadius: '10px',
                                                                border: '1px solid var(--color-border-light)',
                                                                backgroundColor: 'white',
                                                                overflowX: 'auto',
                                                                WebkitOverflowScrolling: 'touch',
                                                                boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
                                                            }}
                                                        >
                                                            {isMultiRow && (
                                                                <div style={{
                                                                    padding: '0.3rem 0.65rem',
                                                                    backgroundColor: '#f8fafc',
                                                                    borderBottom: '1px solid var(--color-border-light)',
                                                                    display: 'flex',
                                                                    justifyContent: 'space-between',
                                                                    alignItems: 'center',
                                                                    fontSize: '0.69rem',
                                                                    fontWeight: 800,
                                                                    color: 'var(--color-text-muted)'
                                                                }}>
                                                                    <span>Fila ${rowIndex + 1} (${rowDates.length} ${rowDates.length === 1 ? 'día' : 'días'})</span>
                                                                    <span>${firstMeta.shortDate} (${firstMeta.weekdayLabel}) — ${lastMeta.shortDate} (${lastMeta.weekdayLabel})</span>
                                                                </div>
                                                            )}
                                                            <table style={{
                                                                borderCollapse: 'separate',
                                                                borderSpacing: 0,
                                                                width: 'max-content',
                                                                minWidth: '100%',
                                                                fontSize: '0.76rem'
                                                            }}>
                                                                <thead>
                                                                    <tr>
                                                                        <th style={{
                                                                            position: 'sticky',
                                                                            left: 0,
                                                                            zIndex: 3,
                                                                            backgroundColor: '#f8fafc',
                                                                            padding: '0.38rem 0.6rem',
                                                                            textAlign: 'left',
                                                                            fontWeight: 800,
                                                                            color: 'var(--color-text-muted)',
                                                                            borderBottom: '1px solid var(--color-border-light)',
                                                                            borderRight: '1px solid var(--color-border-light)',
                                                                            minWidth: '108px'
                                                                        }}>
                                                                            Día / Fecha
                                                                        </th>
                                                                        {rowDates.map(dateStr => {
                                                                            const meta = getSpecialDayMeta(dateStr);
                                                                            const headerBg = meta.holidayName
                                                                                ? '#fef2f2'
                                                                                : meta.isWeekend
                                                                                    ? '#fffbeb'
                                                                                    : '#f8fafc';
                                                                            const headerColor = meta.holidayName
                                                                                ? '#b91c1c'
                                                                                : meta.isWeekend
                                                                                    ? '#b45309'
                                                                                    : 'var(--color-text)';
                                                                            return (
                                                                                <th
                                                                                    key={dateStr}
                                                                                    style={{
                                                                                        padding: '0.32rem 0.4rem',
                                                                                        textAlign: 'center',
                                                                                        backgroundColor: headerBg,
                                                                                        borderBottom: '1px solid var(--color-border-light)',
                                                                                        borderRight: '1px solid var(--color-border-light)',
                                                                                        minWidth: '88px',
                                                                                        width: '88px'
                                                                                    }}
                                                                                >
                                                                                    <div style={{ fontWeight: 800, color: headerColor, fontSize: '0.7rem', lineHeight: 1.15 }}>
                                                                                        {meta.weekdayLabel} <span style={{ color: 'var(--color-text)', fontWeight: 700 }}>{meta.shortDate}</span>
                                                                                    </div>
                                                                                    {meta.holidayName && (
                                                                                        <div style={{
                                                                                            marginTop: '2px',
                                                                                            fontSize: '0.6rem',
                                                                                            fontWeight: 800,
                                                                                            color: '#b91c1c',
                                                                                            backgroundColor: '#fee2e2',
                                                                                            borderRadius: '5px',
                                                                                            padding: '0px 4px',
                                                                                            whiteSpace: 'nowrap'
                                                                                        }}>
                                                                                            {meta.holidayName}
                                                                                        </div>
                                                                                    )}
                                                                                    {!meta.holidayName && meta.isWeekend && (
                                                                                        <div style={{
                                                                                            marginTop: '1px',
                                                                                            fontSize: '0.58rem',
                                                                                            fontWeight: 700,
                                                                                            color: '#b45309'
                                                                                        }}>
                                                                                            Fin de sem.
                                                                                        </div>
                                                                                    )}
                                                                                </th>
                                                                            );
                                                                        })}
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {/* Fila editable: Precio por noche (€) */}
                                                                    <tr>
                                                                        <td style={{
                                                                            position: 'sticky',
                                                                            left: 0,
                                                                            zIndex: 2,
                                                                            backgroundColor: 'white',
                                                                            padding: '0.35rem 0.6rem',
                                                                            fontWeight: 800,
                                                                            color: 'var(--color-text)',
                                                                            borderBottom: '1px solid var(--color-border-light)',
                                                                            borderRight: '1px solid var(--color-border-light)',
                                                                            whiteSpace: 'nowrap'
                                                                        }}>
                                                                            Precio (€/noche)
                                                                        </td>
                                                                        {rowDates.map(dateStr => {
                                                                            const meta = getSpecialDayMeta(dateStr);
                                                                            const hasDayEntry = Boolean(
                                                                                specialPeriodForm.daily_rates &&
                                                                                Object.prototype.hasOwnProperty.call(specialPeriodForm.daily_rates, dateStr)
                                                                            );
                                                                            const dayEntry = hasDayEntry
                                                                                ? specialPeriodForm.daily_rates[dateStr]
                                                                                : {
                                                                                    price: specialPeriodForm.price_per_night,
                                                                                    min_stay: specialPeriodForm.min_stay
                                                                                };
                                                                            const dayPriceStr = String(dayEntry?.price ?? '');
                                                                            const commonPriceStr = String(specialPeriodForm.price_per_night ?? '');
                                                                            const isInheritedPrice = dayPriceStr.trim() === '';
                                                                            const isDiffPrice =
                                                                                dayPriceStr.trim() !== commonPriceStr.trim() && (
                                                                                    dayPriceStr.trim() === '' ||
                                                                                    commonPriceStr.trim() === '' ||
                                                                                    Number(dayPriceStr) !== Number(commonPriceStr)
                                                                                );
                                                                            const preview = resolveSpecialDayInheritancePreview({
                                                                                dateStr,
                                                                                houseId: selectedHouse,
                                                                                house: currentHouse,
                                                                                pricingSeasons,
                                                                                calendarSettings,
                                                                                defaultMinStay: 2
                                                                            });

                                                                            return (
                                                                                <td
                                                                                    key={`price-${dateStr}`}
                                                                                    style={{
                                                                                        padding: '0.28rem 0.35rem',
                                                                                        backgroundColor: meta.isWeekend ? 'rgba(254, 243, 199, 0.28)' : 'white',
                                                                                        borderBottom: '1px solid var(--color-border-light)',
                                                                                        borderRight: '1px solid var(--color-border-light)',
                                                                                        textAlign: 'center',
                                                                                        verticalAlign: 'top',
                                                                                        minWidth: '88px',
                                                                                        width: '88px'
                                                                                    }}
                                                                                >
                                                                                    <input
                                                                                        type="number"
                                                                                        min="0.01"
                                                                                        step="any"
                                                                                        aria-label={`Precio ${dateStr}`}
                                                                                        placeholder={preview.inheritedPrice !== null ? `${preview.inheritedPrice}` : 'Heredar'}
                                                                                        value={dayPriceStr}
                                                                                        onChange={e => handleSpecialSingleDayChange(dateStr, 'price', e.target.value)}
                                                                                        disabled={specialPeriodSaving}
                                                                                        style={{
                                                                                            width: '74px',
                                                                                            padding: '0.26rem 0.35rem',
                                                                                            borderRadius: '7px',
                                                                                            border: isDiffPrice ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                                                                                            backgroundColor: isInheritedPrice
                                                                                                ? '#f0f9ff'
                                                                                                : (isDiffPrice ? 'rgba(44, 94, 79, 0.06)' : 'white'),
                                                                                            fontWeight: 800,
                                                                                            fontSize: '0.78rem',
                                                                                            textAlign: 'center',
                                                                                            color: 'var(--color-text)'
                                                                                        }}
                                                                                    />
                                                                                    {isInheritedPrice && (
                                                                                        <div style={{
                                                                                            marginTop: '2px',
                                                                                            fontSize: '0.58rem',
                                                                                            fontWeight: 700,
                                                                                            color: '#0369a1',
                                                                                            lineHeight: 1.15,
                                                                                            whiteSpace: 'nowrap'
                                                                                        }}>
                                                                                            {preview.inheritedPrice !== null
                                                                                                ? `Her. ${preview.inheritedPrice} € (${preview.inheritedPriceShortLabel})`
                                                                                                : 'Her. (Sin tarifa)'}
                                                                                        </div>
                                                                                    )}
                                                                                    {preview.manualPrice !== null && (
                                                                                        <div style={{
                                                                                            marginTop: '2px',
                                                                                            fontSize: '0.56rem',
                                                                                            fontWeight: 800,
                                                                                            color: '#b45309',
                                                                                            lineHeight: 1.1,
                                                                                            whiteSpace: 'nowrap'
                                                                                        }}>
                                                                                            ⚠️ Manual: {preview.manualPrice} €
                                                                                        </div>
                                                                                    )}
                                                                                </td>
                                                                            );
                                                                        })}
                                                                    </tr>

                                                                    {/* Fila editable: Estancia mínima (noches) */}
                                                                    <tr>
                                                                        <td style={{
                                                                            position: 'sticky',
                                                                            left: 0,
                                                                            zIndex: 2,
                                                                            backgroundColor: 'white',
                                                                            padding: '0.35rem 0.6rem',
                                                                            fontWeight: 800,
                                                                            color: 'var(--color-text)',
                                                                            borderRight: '1px solid var(--color-border-light)',
                                                                            whiteSpace: 'nowrap'
                                                                        }}>
                                                                            Estancia mín.
                                                                        </td>
                                                                        {rowDates.map(dateStr => {
                                                                            const meta = getSpecialDayMeta(dateStr);
                                                                            const hasDayEntry = Boolean(
                                                                                specialPeriodForm.daily_rates &&
                                                                                Object.prototype.hasOwnProperty.call(specialPeriodForm.daily_rates, dateStr)
                                                                            );
                                                                            const dayEntry = hasDayEntry
                                                                                ? specialPeriodForm.daily_rates[dateStr]
                                                                                : {
                                                                                    price: specialPeriodForm.price_per_night,
                                                                                    min_stay: specialPeriodForm.min_stay
                                                                                };
                                                                            const dayMinStayStr = String(dayEntry?.min_stay ?? '');
                                                                            const commonMinStayStr = String(specialPeriodForm.min_stay ?? '');
                                                                            const isInheritedMinStay = dayMinStayStr.trim() === '';
                                                                            const isDiffMinStay =
                                                                                dayMinStayStr.trim() !== commonMinStayStr.trim() && (
                                                                                    dayMinStayStr.trim() === '' ||
                                                                                    commonMinStayStr.trim() === '' ||
                                                                                    Number(dayMinStayStr) !== Number(commonMinStayStr)
                                                                                );
                                                                            const preview = resolveSpecialDayInheritancePreview({
                                                                                dateStr,
                                                                                houseId: selectedHouse,
                                                                                house: currentHouse,
                                                                                pricingSeasons,
                                                                                calendarSettings,
                                                                                defaultMinStay: 2
                                                                            });

                                                                            return (
                                                                                <td
                                                                                    key={`minstay-${dateStr}`}
                                                                                    style={{
                                                                                        padding: '0.28rem 0.35rem',
                                                                                        backgroundColor: meta.isWeekend ? 'rgba(254, 243, 199, 0.28)' : 'white',
                                                                                        borderRight: '1px solid var(--color-border-light)',
                                                                                        textAlign: 'center',
                                                                                        verticalAlign: 'top',
                                                                                        minWidth: '88px',
                                                                                        width: '88px'
                                                                                    }}
                                                                                >
                                                                                    <input
                                                                                        type="number"
                                                                                        min="1"
                                                                                        step="1"
                                                                                        aria-label={`Estancia mínima ${dateStr}`}
                                                                                        placeholder={String(preview.inheritedMinStay)}
                                                                                        value={dayMinStayStr}
                                                                                        onChange={e => handleSpecialSingleDayChange(dateStr, 'min_stay', e.target.value)}
                                                                                        disabled={specialPeriodSaving}
                                                                                        style={{
                                                                                            width: '74px',
                                                                                            padding: '0.26rem 0.35rem',
                                                                                            borderRadius: '7px',
                                                                                            border: isDiffMinStay ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                                                                                            backgroundColor: isInheritedMinStay
                                                                                                ? '#f0f9ff'
                                                                                                : (isDiffMinStay ? 'rgba(44, 94, 79, 0.06)' : 'white'),
                                                                                            fontWeight: 800,
                                                                                            fontSize: '0.78rem',
                                                                                            textAlign: 'center',
                                                                                            color: 'var(--color-text)'
                                                                                        }}
                                                                                    />
                                                                                    {isInheritedMinStay && (
                                                                                        <div style={{
                                                                                            marginTop: '2px',
                                                                                            fontSize: '0.58rem',
                                                                                            fontWeight: 700,
                                                                                            color: '#0369a1',
                                                                                            lineHeight: 1.15,
                                                                                            whiteSpace: 'nowrap'
                                                                                        }}>
                                                                                            Her. {preview.inheritedMinStay}n ({preview.inheritedMinStayLabel})
                                                                                        </div>
                                                                                    )}
                                                                                    {preview.manualMinStay !== null && (
                                                                                        <div style={{
                                                                                            marginTop: '2px',
                                                                                            fontSize: '0.56rem',
                                                                                            fontWeight: 800,
                                                                                            color: '#b45309',
                                                                                            lineHeight: 1.1,
                                                                                            whiteSpace: 'nowrap'
                                                                                        }}>
                                                                                            ⚠️ Manual mín. {preview.manualMinStay}n
                                                                                        </div>
                                                                                    )}
                                                                                </td>
                                                                            );
                                                                        })}
                                                                    </tr>
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        );
                                            })()}
                                            {hasCustomDays && (
                                                <div style={{ fontSize: '0.7rem', color: 'var(--color-primary)', fontWeight: 700 }}>
                                                    ✓ Este periodo tiene días con precio o estancia mínima personalizados (resaltados en la tabla).
                                                </div>
                                            )}
                                        </>
                                    ) : (
                                        <div style={{ fontSize: '0.73rem', color: 'var(--color-text-muted)', padding: '0.25rem 0' }}>
                                            Selecciona las fechas de inicio y fin para desplegar la tabla diaria de precios y estancias mínimas.
                                        </div>
                                    )}
                                </div>

                                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                    <button
                                        type="button"
                                        onClick={handleCancelSpecialPeriodForm}
                                        disabled={specialPeriodSaving}
                                        style={{
                                            padding: '0.5rem 1rem',
                                            backgroundColor: 'transparent',
                                            color: 'var(--color-text-muted)',
                                            border: '1px solid var(--color-border)',
                                            borderRadius: '10px',
                                            fontWeight: 700,
                                            fontSize: '0.8rem',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleSaveSpecialPeriod}
                                        disabled={specialPeriodSaving || !secureSeasonWritesEnabled}
                                        style={{
                                            minWidth: '150px',
                                            padding: '0.5rem 1.15rem',
                                            backgroundColor: 'var(--color-primary)',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '10px',
                                            fontWeight: 800,
                                            fontSize: '0.8rem',
                                            cursor: (!secureSeasonWritesEnabled || specialPeriodSaving) ? 'not-allowed' : 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '0.4rem',
                                            opacity: (!secureSeasonWritesEnabled || specialPeriodSaving) ? 0.6 : 1
                                        }}
                                    >
                                        <Save size={15} />
                                        {specialPeriodSaving ? 'Guardando...' : (editingSpecialPeriodId ? 'Guardar Cambios' : 'Crear Periodo')}
                                    </button>
                                </div>
                            </div>
                        );
                    })()}

                    {/* Lista de Periodos Especiales agrupada por Temporadas reales (P7-C9B) */}
                    {(() => {
                        const todayStr = formatLocalDate(new Date());
                        const housePeriods = (pricingSpecialPeriods || []).filter(p => p.house_id === selectedHouse);
                        const houseSeasons = (pricingSeasons || []).filter(s => s.house_id === selectedHouse);

                        const grouped = groupSpecialPeriodsBySeason({
                            periods: housePeriods,
                            seasons: houseSeasons,
                            todayStr
                        });

                        const renderCompactPeriodCard = (item, isHistorical = false) => {
                            const period = item.period || item;
                            const isDeleting = deletingSpecialPeriodId === period.id;
                            const summary = summarizeSpecialPeriodRates(period, {
                                pricingSeasons: houseSeasons,
                                house: currentHouse,
                                defaultMinStay: 2
                            });
                            const manualCardWarning = getSpecialPeriodManualOverridesSummary({
                                startDate: period.start_date,
                                endDate: period.end_date,
                                houseId: selectedHouse,
                                calendarSettings
                            });

                            return (
                                <div
                                    key={period.id}
                                    style={{
                                        padding: '0.6rem 0.85rem',
                                        backgroundColor: isHistorical ? 'rgba(0, 0, 0, 0.015)' : 'white',
                                        borderRadius: '10px',
                                        border: '1px solid var(--color-border)',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '0.45rem',
                                        opacity: isHistorical ? 0.82 : 1
                                    }}
                                >
                                    {/* Fila horizontal compacta: Nombre + Fechas + Aviso (si procede) + Resumen Precio/Estancia + Botones Editar/Eliminar */}
                                    <div style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: '0.65rem',
                                        flexWrap: 'wrap'
                                    }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', flex: '1 1 260px' }}>
                                            <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--color-text)' }}>
                                                {period.name}
                                            </span>
                                            <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                                {formatDateSpanish(period.start_date)} → {formatDateSpanish(period.end_date)}
                                            </span>
                                            {item.warning && (
                                                <span
                                                    style={{
                                                        fontSize: '0.66rem',
                                                        fontWeight: 800,
                                                        padding: '2px 8px',
                                                        borderRadius: '12px',
                                                        backgroundColor: '#fffbeb',
                                                        color: '#b45309',
                                                        border: '1px solid #fde68a'
                                                    }}
                                                >
                                                    ⚠️ {item.warning}
                                                </span>
                                            )}
                                            {manualCardWarning.count > 0 && (
                                                <span
                                                    title={manualCardWarning.message}
                                                    style={{
                                                        fontSize: '0.66rem',
                                                        fontWeight: 800,
                                                        padding: '2px 8px',
                                                        borderRadius: '12px',
                                                        backgroundColor: '#fffbeb',
                                                        color: '#b45309',
                                                        border: '1px solid #fde68a'
                                                    }}
                                                >
                                                    ⚠️ {manualCardWarning.shortLabel}
                                                </span>
                                            )}
                                        </div>

                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                                            <div style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '0.65rem',
                                                padding: '0.28rem 0.65rem',
                                                backgroundColor: 'var(--color-surface)',
                                                borderRadius: '8px',
                                                border: '1px solid var(--color-border-light)',
                                                fontSize: '0.76rem'
                                            }}>
                                                <span>
                                                    <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Precio: </span>
                                                    <strong style={{ color: 'var(--color-text)', fontWeight: 800 }}>{summary.priceLabel}</strong>
                                                </span>
                                                <span style={{ color: 'var(--color-border)' }}>|</span>
                                                <span>
                                                    <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>Mín.: </span>
                                                    <strong style={{ color: 'var(--color-text)', fontWeight: 800 }}>{summary.minStayLabel}</strong>
                                                </span>
                                            </div>

                                            {adminAuthStatus === 'authorized' && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleStartEditSpecialPeriod(period)}
                                                        disabled={isDeleting || specialPeriodSaving}
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: '0.25rem',
                                                            padding: '0.3rem 0.6rem',
                                                            backgroundColor: 'white',
                                                            color: 'var(--color-primary)',
                                                            border: '1px solid var(--color-border)',
                                                            borderRadius: '7px',
                                                            fontSize: '0.72rem',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            opacity: (isDeleting || specialPeriodSaving) ? 0.5 : 1
                                                        }}
                                                    >
                                                        <Edit2 size={12} />
                                                        Editar
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteSpecialPeriod(period)}
                                                        disabled={isDeleting || specialPeriodSaving}
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: '0.25rem',
                                                            padding: '0.3rem 0.6rem',
                                                            backgroundColor: 'white',
                                                            color: '#ef4444',
                                                            border: '1px solid rgba(239, 68, 68, 0.3)',
                                                            borderRadius: '7px',
                                                            fontSize: '0.72rem',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            opacity: (isDeleting || specialPeriodSaving) ? 0.5 : 1
                                                        }}
                                                    >
                                                        {isDeleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                                                        {isDeleting ? 'Eliminando...' : 'Eliminar'}
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Filas de tarifas diarias (máximo 7 días por fila) cuando existen valores variables */}
                                    {(summary.hasVariablePrices || summary.hasVariableMinStay) && summary.days.length > 0 && (() => {
                                        const savedDayRows = splitSpecialPeriodDaysIntoRows(summary.days, specialPeriodGridCols || 7);
                                        return (
                                            <div style={{
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: '0.35rem',
                                                marginTop: '0.2rem'
                                            }}>
                                                {savedDayRows.map((rowDays, rowIdx) => (
                                                    <div
                                                        key={`saved-day-row-${rowIdx}`}
                                                        style={{
                                                            display: 'flex',
                                                            flexWrap: 'wrap',
                                                            gap: '0.3rem',
                                                            alignItems: 'center'
                                                        }}
                                                    >
                                                        {savedDayRows.length > 1 && (
                                                            <span style={{
                                                                fontSize: '0.62rem',
                                                                fontWeight: 800,
                                                                color: 'var(--color-text-muted)',
                                                                marginRight: '0.15rem',
                                                                minWidth: '38px'
                                                            }}>
                                                                Fila ${rowIdx + 1}:
                                                            </span>
                                                        )}
                                                        {rowDays.map(day => (
                                                            <div
                                                                key={day.dateStr}
                                                                style={{
                                                                    padding: '0.22rem 0.45rem',
                                                                    borderRadius: '6px',
                                                                    border: '1px solid var(--color-border-light)',
                                                                    backgroundColor: day.isWeekend ? '#fffbeb' : '#f8fafc',
                                                                    fontSize: '0.67rem',
                                                                    textAlign: 'center',
                                                                    minWidth: '58px',
                                                                    flex: '0 0 auto',
                                                                    lineHeight: 1.2
                                                                }}
                                                            >
                                                                <div style={{ fontWeight: 800, color: day.isWeekend ? '#b45309' : 'var(--color-text-muted)' }}>
                                                                    {day.weekdayLabel} {day.shortDate}
                                                                </div>
                                                                <div style={{ fontWeight: 800, color: 'var(--color-text)' }}>
                                                                    {day.price !== null
                                                                        ? `${day.price} €`
                                                                        : (day.effectiveRefPrice !== null ? `Her. ${day.effectiveRefPrice} €` : 'Heredado')} · <span style={{ fontWeight: 600, color: 'var(--color-text-muted)' }}>{day.min_stay !== null ? `${day.min_stay}n` : `Her. ${day.effectiveRefMinStay}n`}</span>
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })()}
                                </div>
                            );
                        };

                        const renderSeasonGroupAccordion =  (group, isHistoricalGroup = false) => {
                            const isOpen = isSpecialSeasonGroupOpen(openSpecialSeasonGroups, group.key);
                            const isOutOfSeason = group.type === 'out_of_season';
                            const count = group.items.length;

                            return (
                                <div
                                    key={group.key}
                                    style={{
                                        borderRadius: '12px',
                                        border: isOutOfSeason
                                            ? '1px solid #fcd34d'
                                            : '1px solid var(--color-border)',
                                        backgroundColor: isOutOfSeason
                                            ? '#fffbeb'
                                            : 'rgba(248, 250, 252, 0.7)',
                                        overflow: 'hidden'
                                    }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => handleToggleSpecialSeasonGroup(group.key)}
                                        aria-expanded={isOpen}
                                        style={{
                                            width: '100%',
                                            background: 'none',
                                            border: 'none',
                                            padding: '0.65rem 0.9rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: '0.6rem',
                                            cursor: 'pointer',
                                            textAlign: 'left',
                                            flexWrap: 'wrap'
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                            <span style={{
                                                fontSize: '0.86rem',
                                                fontWeight: 800,
                                                color: isOutOfSeason ? '#92400e' : 'var(--color-primary)'
                                            }}>
                                                {group.title}
                                            </span>
                                            {group.start_date && group.end_date && (
                                                <span style={{
                                                    fontSize: '0.75rem',
                                                    fontWeight: 600,
                                                    color: 'var(--color-text-muted)'
                                                }}>
                                                    ({formatDateSpanish(group.start_date)} → {formatDateSpanish(group.end_date)})
                                                </span>
                                            )}
                                            <span style={{
                                                fontSize: '0.7rem',
                                                fontWeight: 800,
                                                padding: '2px 8px',
                                                borderRadius: '12px',
                                                backgroundColor: isOutOfSeason
                                                    ? '#fef3c7'
                                                    : 'rgba(46, 90, 53, 0.1)',
                                                color: isOutOfSeason ? '#92400e' : 'var(--color-primary)',
                                                border: isOutOfSeason
                                                    ? '1px solid #fde68a'
                                                    : '1px solid rgba(46, 90, 53, 0.2)'
                                            }}>
                                                {count} {count === 1 ? 'periodo' : 'periodos'}
                                            </span>
                                            {group.warningCount > 0 && (
                                                <span style={{
                                                    fontSize: '0.68rem',
                                                    fontWeight: 800,
                                                    padding: '2px 7px',
                                                    borderRadius: '12px',
                                                    backgroundColor: '#fef3c7',
                                                    color: '#b45309',
                                                    border: '1px solid #fde68a'
                                                }}>
                                                    ⚠️ {group.warningCount} con aviso
                                                </span>
                                            )}
                                        </div>

                                        <div style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.35rem',
                                            fontSize: '0.75rem',
                                            fontWeight: 700,
                                            color: isOutOfSeason ? '#92400e' : 'var(--color-primary)'
                                        }}>
                                            <span>{isOpen ? 'Cerrar grupo' : 'Ver periodos'}</span>
                                            {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                        </div>
                                    </button>

                                    {isOpen && (
                                        <div style={{
                                            padding: '0.65rem 0.85rem 0.8rem',
                                            borderTop: isOutOfSeason ? '1px solid #fde68a' : '1px solid var(--color-border-light)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.5rem',
                                            backgroundColor: 'white'
                                        }}>
                                            {isOutOfSeason && (
                                                <div style={{
                                                    fontSize: '0.73rem',
                                                    color: '#92400e',
                                                    backgroundColor: '#fffbeb',
                                                    padding: '0.45rem 0.65rem',
                                                    borderRadius: '8px',
                                                    border: '1px solid #fde68a',
                                                    fontWeight: 600
                                                }}>
                                                    Estos periodos especiales no coinciden con ninguna Temporada Base activa configurada para esta casa.
                                                </div>
                                            )}
                                            {group.items.length === 0 ? (
                                                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', padding: '0.35rem 0.2rem' }}>
                                                    No hay periodos especiales configurados dentro de esta temporada.
                                                </div>
                                            ) : (
                                                group.items.map(item => renderCompactPeriodCard(item, isHistoricalGroup))
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        };

                        if (housePeriods.length === 0 && grouped.activeSeasonGroups.length === 0) {
                            return (
                                <div style={{ textAlign: 'center', padding: '1.25rem 1rem', backgroundColor: 'rgba(0, 0, 0, 0.02)', borderRadius: '14px', border: '1px dashed var(--color-border)' }}>
                                    <p style={{ fontWeight: 700, color: 'var(--color-text)', marginBottom: '0.3rem', fontSize: '0.88rem' }}>
                                        Todavía no hay periodos especiales configurados para esta casa.
                                    </p>
                                    <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: 0 }}>
                                        Las fechas se regirán por las Temporadas Base o Tarifas Maestras.
                                    </p>
                                </div>
                            );
                        }

                        return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                                {grouped.activeSeasonGroups.map(group => renderSeasonGroupAccordion(group, false))}

                                {grouped.outOfSeasonGroup && grouped.outOfSeasonGroup.items.length > 0 && (
                                    renderSeasonGroupAccordion(grouped.outOfSeasonGroup, false)
                                )}

                                {grouped.historicalCount > 0 && (
                                    <div style={{ marginTop: '0.35rem', borderTop: '1px solid var(--color-border-light)', paddingTop: '0.6rem' }}>
                                        <button
                                            type="button"
                                            onClick={() => setShowHistoricalSpecialPeriods(!showHistoricalSpecialPeriods)}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: 'var(--color-primary)',
                                                fontSize: '0.82rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '0.35rem',
                                                padding: '0.3rem 0'
                                            }}
                                        >
                                            {showHistoricalSpecialPeriods ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                            {showHistoricalSpecialPeriods
                                                ? 'Ocultar periodos históricos'
                                                : `Ver periodos históricos (${grouped.historicalCount})`
                                            }
                                        </button>
                                        {showHistoricalSpecialPeriods && (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                                                {grouped.historicalGroups.map(group => renderSeasonGroupAccordion(group, true))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })()}
                        </div>
                    )}
                </div>

                {/* 3.5. SUPLEMENTOS DE PAQUETE (FASE P7-E5A.3 - MODO DEMOSTRACIÓN EN MEMORIA) */}
                <div
                    className="card-package-supplements glass-card"
                    style={{
                        padding: '1.25rem 1.5rem',
                        borderRadius: '20px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'var(--color-surface)',
                        width: '100%'
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setIsPackageSupplementsOpen(prev => !prev)}
                        aria-expanded={isPackageSupplementsOpen}
                        style={{
                            width: '100%',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                            flexWrap: 'wrap'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <Tag size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                Suplementos de Paquete
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 800,
                                    padding: '3px 10px',
                                    borderRadius: '20px',
                                    backgroundColor: '#eff6ff',
                                    color: '#1d4ed8',
                                    border: '1px solid #bfdbfe',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.3rem'
                                }}
                            >
                                <Lock size={12} />
                                Conexión Supabase activa (Solo Lectura)
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    padding: '3px 9px',
                                    borderRadius: '20px',
                                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                    color: 'var(--color-primary)',
                                    border: '1px solid rgba(46, 90, 53, 0.25)'
                                }}
                            >
                                {packageSupplements.filter(s => s.is_active).length} activos / {packageSupplements.length} totales
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                            <span>{isPackageSupplementsOpen ? 'Ocultar sección' : 'Abrir sección'}</span>
                            {isPackageSupplementsOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                    </button>

                    {isPackageSupplementsOpen && (
                        <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', width: '100%' }}>
                            {/* AVISO INFORMATIVO DE CONEXIÓN CON SUPABASE Y CAPACIDAD DE ESCRITURA CONFIRMADA POR SERVIDOR */}
                            {packageSupplementsFetchSource === 'admin' && !packageSupplementsLoading && !packageSupplementsError && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.6rem',
                                    padding: '0.75rem 1rem',
                                    backgroundColor: serverSupplementWritesEnabled ? '#f0fdf4' : '#eff6ff',
                                    borderRadius: '12px',
                                    border: `1px solid ${serverSupplementWritesEnabled ? '#bbf7d0' : '#bfdbfe'}`,
                                    color: serverSupplementWritesEnabled ? '#166534' : '#1e40af',
                                    fontSize: '0.82rem',
                                    marginBottom: '1.25rem'
                                }}>
                                    <ShieldCheck size={18} style={{ flexShrink: 0, color: serverSupplementWritesEnabled ? '#16a34a' : '#2563eb' }} />
                                    <div>
                                        <strong>Conexión con Supabase verificada:</strong> La tabla <code>public.pricing_package_supplements</code> está conectada en tiempo real.{' '}
                                        {serverSupplementWritesEnabled ? (
                                            <span>El servidor ha confirmado que las operaciones de escritura están <strong>habilitadas</strong> para este entorno Preview.</span>
                                        ) : (
                                            <span>El servidor mantiene las operaciones de escritura <strong>bloqueadas</strong> de forma preventiva en este entorno.</span>
                                        )}
                                    </div>
                                </div>
                            )}

                            {packageSupplementsError && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.6rem',
                                    padding: '0.75rem 1rem',
                                    backgroundColor: '#fee2e2',
                                    borderRadius: '12px',
                                    border: '1px solid #fca5a5',
                                    color: '#991b1b',
                                    fontSize: '0.82rem',
                                    marginBottom: '1.25rem'
                                }}>
                                    <AlertTriangle size={18} style={{ flexShrink: 0, color: '#dc2626' }} />
                                    <div>{packageSupplementsError}</div>
                                </div>
                            )}

                            {packageSupplementsLoading && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '0.6rem',
                                    padding: '1.25rem',
                                    color: 'var(--color-text-muted)',
                                    fontSize: '0.84rem'
                                }}>
                                    <Loader2 size={18} className="animate-spin" />
                                    <span>Consultando pricing_package_supplements en Supabase...</span>
                                </div>
                            )}

                            {/* BARRA DE HERRAMIENTAS: FILTROS Y BOTÓN NUEVO SUPLEMENTO */}
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '0.75rem',
                                flexWrap: 'wrap',
                                marginBottom: '1.25rem'
                            }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                                    {/* Filtro por Casa */}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                        <label htmlFor="supp-filter-house" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                                            Casa:
                                        </label>
                                        <select
                                            id="supp-filter-house"
                                            value={suppFilterHouse}
                                            onChange={(e) => setSuppFilterHouse(e.target.value)}
                                            disabled={supplementSaving || Boolean(supplementTogglingId)}
                                            style={{
                                                padding: '0.35rem 0.65rem',
                                                borderRadius: '8px',
                                                border: '1px solid var(--color-border)',
                                                fontSize: '0.78rem',
                                                fontWeight: 600,
                                                backgroundColor: 'var(--color-surface)',
                                                color: 'var(--color-text)',
                                                cursor: (supplementSaving || Boolean(supplementTogglingId)) ? 'not-allowed' : 'pointer',
                                                opacity: (supplementSaving || Boolean(supplementTogglingId)) ? 0.6 : 1
                                            }}
                                        >
                                            <option value="all">Todas las casas</option>
                                            <option value="gredos">La Libélula Gredos</option>
                                            <option value="valles">La Libélula Valles</option>
                                        </select>
                                    </div>

                                    {/* Filtro por Estado */}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                        <label htmlFor="supp-filter-status" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                                            Estado:
                                        </label>
                                        <select
                                            id="supp-filter-status"
                                            value={suppFilterStatus}
                                            onChange={(e) => setSuppFilterStatus(e.target.value)}
                                            disabled={supplementSaving || Boolean(supplementTogglingId)}
                                            style={{
                                                padding: '0.35rem 0.65rem',
                                                borderRadius: '8px',
                                                border: '1px solid var(--color-border)',
                                                fontSize: '0.78rem',
                                                fontWeight: 600,
                                                backgroundColor: 'var(--color-surface)',
                                                color: 'var(--color-text)',
                                                cursor: (supplementSaving || Boolean(supplementTogglingId)) ? 'not-allowed' : 'pointer',
                                                opacity: (supplementSaving || Boolean(supplementTogglingId)) ? 0.6 : 1
                                            }}
                                        >
                                            <option value="all">Todos los estados</option>
                                            <option value="active">Solo Activos</option>
                                            <option value="inactive">Solo Inactivos</option>
                                        </select>
                                    </div>
                                </div>

                                {!isSupplementFormOpen && (
                                    <button
                                        type="button"
                                        onClick={handleStartNewSupplement}
                                        disabled={supplementSaving || Boolean(supplementTogglingId)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.35rem',
                                            padding: '0.45rem 0.85rem',
                                            backgroundColor: 'var(--color-primary)',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '10px',
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            cursor: (supplementSaving || Boolean(supplementTogglingId)) ? 'not-allowed' : 'pointer',
                                            opacity: (supplementSaving || Boolean(supplementTogglingId)) ? 0.6 : 1
                                        }}
                                    >
                                        <Plus size={16} />
                                        Nuevo Suplemento
                                    </button>
                                )}
                            </div>

                            {/* BANNER DE ADVERTENCIA: OPERACIÓN GUARDADA PERO LISTA NO ACTUALIZADA */}
                            {supplementSyncWarning && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '0.75rem',
                                    padding: '0.75rem 1rem',
                                    backgroundColor: '#fffbeb',
                                    border: '1px solid #fde68a',
                                    borderRadius: '12px',
                                    color: '#92400e',
                                    fontSize: '0.82rem',
                                    fontWeight: 600,
                                    marginBottom: '1.25rem',
                                    flexWrap: 'wrap'
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: '1 1 280px' }}>
                                        <AlertTriangle size={18} style={{ color: '#d97706', flexShrink: 0 }} />
                                        <span>{supplementSyncWarning}</span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                const res = await fetchPackageSupplements();
                                                if (res?.success) setSupplementSyncWarning(null);
                                            }}
                                            disabled={packageSupplementsLoading}
                                            style={{
                                                padding: '0.35rem 0.75rem',
                                                backgroundColor: '#d97706',
                                                color: 'white',
                                                border: 'none',
                                                borderRadius: '8px',
                                                fontSize: '0.76rem',
                                                fontWeight: 700,
                                                cursor: packageSupplementsLoading ? 'not-allowed' : 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '0.35rem'
                                            }}
                                        >
                                            {packageSupplementsLoading ? (
                                                <>
                                                    <Loader2 size={12} className="animate-spin" />
                                                    Sincronizando...
                                                </>
                                            ) : (
                                                'Reintentar Sincronización'
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setSupplementSyncWarning(null)}
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#92400e', padding: '0.2rem' }}
                                            title="Cerrar aviso"
                                        >
                                            <X size={16} />
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* FORMULARIO DE ALTA / EDICIÓN */}
                            {isSupplementFormOpen && (
                                <div style={{
                                    backgroundColor: 'rgba(0, 0, 0, 0.02)',
                                    borderRadius: '16px',
                                    border: '1px solid var(--color-border)',
                                    padding: '1.25rem',
                                    marginBottom: '1.5rem'
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
                                        <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                            {editingSupplementId ? 'Editar Suplemento de Paquete' : 'Crear Nuevo Suplemento de Paquete'}
                                        </h4>
                                        <button
                                            type="button"
                                            disabled={supplementSaving}
                                            onClick={handleCancelSupplementForm}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                cursor: supplementSaving ? 'not-allowed' : 'pointer',
                                                color: 'var(--color-text-muted)',
                                                opacity: supplementSaving ? 0.4 : 1
                                            }}
                                            title="Cerrar formulario"
                                        >
                                            <X size={18} />
                                        </button>
                                    </div>

                                    {supplementFormError && (
                                        <div style={{
                                            padding: '0.6rem 0.85rem',
                                            backgroundColor: '#fee2e2',
                                            border: '1px solid #fca5a5',
                                            borderRadius: '8px',
                                            color: '#991b1b',
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            marginBottom: '1rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.5rem'
                                        }}>
                                            <AlertTriangle size={16} />
                                            <span>{supplementFormError}</span>
                                        </div>
                                    )}

                                    {supplementFormSuccess && (
                                        <div style={{
                                            padding: '0.6rem 0.85rem',
                                            backgroundColor: '#ecfdf5',
                                            border: '1px solid #a7f3d0',
                                            borderRadius: '8px',
                                            color: '#065f46',
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            marginBottom: '1rem'
                                        }}>
                                            {supplementFormSuccess}
                                        </div>
                                    )}

                                    <form onSubmit={handleSaveSupplement}>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem', marginBottom: '1rem' }}>
                                            {/* Casa */}
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.3rem', color: 'var(--color-text)' }}>
                                                    Casa
                                                </label>
                                                <select
                                                    value={supplementForm.house_id}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, house_id: e.target.value }))}
                                                    disabled={Boolean(editingSupplementId) || supplementSaving}
                                                    style={{
                                                        width: '100%',
                                                        padding: '0.5rem 0.75rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.82rem',
                                                        backgroundColor: (editingSupplementId || supplementSaving) ? 'rgba(0,0,0,0.04)' : 'white',
                                                        cursor: (editingSupplementId || supplementSaving) ? 'not-allowed' : 'pointer'
                                                    }}
                                                >
                                                    <option value="gredos">La Libélula Gredos</option>
                                                    <option value="valles">La Libélula Valles</option>
                                                </select>
                                                {editingSupplementId && (
                                                    <span style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)' }}>La casa es inmutable al editar.</span>
                                                )}
                                            </div>

                                            {/* Fecha */}
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.3rem', color: 'var(--color-text)' }}>
                                                    Fecha (YYYY-MM-DD)
                                                </label>
                                                <input
                                                    type="date"
                                                    value={supplementForm.date}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, date: e.target.value }))}
                                                    disabled={supplementSaving}
                                                    required
                                                    style={{
                                                        width: '100%',
                                                        padding: '0.45rem 0.75rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.82rem',
                                                        backgroundColor: supplementSaving ? 'rgba(0,0,0,0.04)' : 'white',
                                                        cursor: supplementSaving ? 'not-allowed' : 'pointer'
                                                    }}
                                                />
                                            </div>

                                            {/* Concepto */}
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.3rem', color: 'var(--color-text)' }}>
                                                    Concepto (ej. Nochebuena)
                                                </label>
                                                <input
                                                    type="text"
                                                    value={supplementForm.name}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, name: e.target.value }))}
                                                    placeholder="Nombre del suplemento"
                                                    maxLength={100}
                                                    disabled={supplementSaving}
                                                    required
                                                    style={{
                                                        width: '100%',
                                                        padding: '0.45rem 0.75rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.82rem',
                                                        backgroundColor: supplementSaving ? 'rgba(0,0,0,0.04)' : 'white',
                                                        cursor: supplementSaving ? 'not-allowed' : 'text'
                                                    }}
                                                />
                                            </div>

                                            {/* Importe */}
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.3rem', color: 'var(--color-text)' }}>
                                                    Importe (€)
                                                </label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    min="0.01"
                                                    value={supplementForm.amount}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, amount: e.target.value }))}
                                                    placeholder="ej. 150.00"
                                                    disabled={supplementSaving}
                                                    required
                                                    style={{
                                                        width: '100%',
                                                        padding: '0.45rem 0.75rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.82rem',
                                                        backgroundColor: supplementSaving ? 'rgba(0,0,0,0.04)' : 'white',
                                                        cursor: supplementSaving ? 'not-allowed' : 'text'
                                                    }}
                                                />
                                            </div>

                                            {/* Ámbito */}
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.3rem', color: 'var(--color-text)' }}>
                                                    Aplicar a paquetes
                                                </label>
                                                <select
                                                    value={supplementForm.applies_to}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, applies_to: e.target.value }))}
                                                    disabled={supplementSaving}
                                                    style={{
                                                        width: '100%',
                                                        padding: '0.5rem 0.75rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid var(--color-border)',
                                                        fontSize: '0.82rem',
                                                        backgroundColor: supplementSaving ? 'rgba(0,0,0,0.04)' : 'white',
                                                        cursor: supplementSaving ? 'not-allowed' : 'pointer'
                                                    }}
                                                >
                                                    <option value="both">Ambos (Semanal y Mensual)</option>
                                                    <option value="weekly">Solo Semanal (6–27 noches)</option>
                                                    <option value="monthly">Solo Mensual (28+ noches)</option>
                                                </select>
                                            </div>

                                            {/* Estado Activo / Inactivo */}
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginTop: '1.4rem' }}>
                                                <input
                                                    type="checkbox"
                                                    id="supp-is-active"
                                                    checked={supplementForm.is_active}
                                                    onChange={(e) => setSupplementForm(prev => ({ ...prev, is_active: e.target.checked }))}
                                                    disabled={supplementSaving}
                                                    style={{ width: '18px', height: '18px', cursor: supplementSaving ? 'not-allowed' : 'pointer' }}
                                                />
                                                <label htmlFor="supp-is-active" style={{ fontSize: '0.82rem', fontWeight: 700, cursor: supplementSaving ? 'not-allowed' : 'pointer', color: 'var(--color-text)' }}>
                                                    Suplemento Activo
                                                </label>
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
                                            <button
                                                type="button"
                                                disabled={supplementSaving}
                                                onClick={handleCancelSupplementForm}
                                                style={{
                                                    padding: '0.45rem 0.9rem',
                                                    borderRadius: '8px',
                                                    border: '1px solid var(--color-border)',
                                                    backgroundColor: 'white',
                                                    fontSize: '0.8rem',
                                                    fontWeight: 600,
                                                    cursor: supplementSaving ? 'not-allowed' : 'pointer',
                                                    opacity: supplementSaving ? 0.6 : 1
                                                }}
                                            >
                                                Cancelar
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={!serverSupplementWritesEnabled || supplementSaving}
                                                title={
                                                    !serverSupplementWritesEnabled
                                                        ? "Operaciones de escritura bloqueadas: el servidor mantiene la salvaguarda de entorno cerrada"
                                                        : supplementSaving
                                                            ? "Guardando suplemento..."
                                                            : editingSupplementId
                                                                ? "Guardar cambios"
                                                                : "Añadir suplemento"
                                                }
                                                style={{
                                                    padding: '0.45rem 0.9rem',
                                                    borderRadius: '8px',
                                                    border: 'none',
                                                    backgroundColor: (!serverSupplementWritesEnabled || supplementSaving) ? '#9ca3af' : 'var(--color-primary)',
                                                    color: 'white',
                                                    fontSize: '0.8rem',
                                                    fontWeight: 700,
                                                    cursor: (!serverSupplementWritesEnabled || supplementSaving) ? 'not-allowed' : 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '0.35rem'
                                                }}
                                            >
                                                {supplementSaving ? (
                                                    <>
                                                        <Loader2 size={12} className="animate-spin" />
                                                        Guardando...
                                                    </>
                                                ) : (
                                                    <>
                                                        {!serverSupplementWritesEnabled && <Lock size={12} />}
                                                        {editingSupplementId
                                                            ? (serverSupplementWritesEnabled ? 'Guardar Cambios' : 'Guardar Cambios (Solo Lectura)')
                                                            : (serverSupplementWritesEnabled ? 'Añadir Suplemento' : 'Añadir Suplemento (Solo Lectura)')
                                                        }
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    </form>
                                </div>
                            )}

                            {/* LISTADO DE SUPLEMENTOS */}
                            {filteredSupplements.length === 0 ? (
                                <div style={{
                                    textAlign: 'center',
                                    padding: '1.75rem',
                                    backgroundColor: 'rgba(0, 0, 0, 0.02)',
                                    borderRadius: '12px',
                                    border: '1px dashed var(--color-border)',
                                    color: 'var(--color-text-muted)',
                                    fontSize: '0.84rem'
                                }}>
                                    {packageSupplements.length === 0
                                        ? 'No hay suplementos de paquete configurados en la base de datos de Supabase.'
                                        : 'No hay suplementos que coincidan con los filtros seleccionados.'}
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                                    {filteredSupplements.map(item => (
                                        <div
                                            key={item.id}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: '0.75rem',
                                                padding: '0.75rem 1rem',
                                                borderRadius: '12px',
                                                border: '1px solid var(--color-border-light)',
                                                backgroundColor: item.is_active ? 'var(--color-surface)' : 'rgba(0,0,0,0.02)',
                                                opacity: item.is_active ? 1 : 0.72,
                                                flexWrap: 'wrap'
                                            }}
                                        >
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', flex: '1 1 280px' }}>
                                                {/* Casa */}
                                                <span style={{
                                                    fontSize: '0.7rem',
                                                    fontWeight: 800,
                                                    padding: '2px 8px',
                                                    borderRadius: '12px',
                                                    backgroundColor: item.house_id === 'gredos' ? 'rgba(46, 90, 53, 0.1)' : 'rgba(30, 64, 175, 0.1)',
                                                    color: item.house_id === 'gredos' ? 'var(--color-primary)' : '#1e40af',
                                                    border: `1px solid ${item.house_id === 'gredos' ? 'rgba(46, 90, 53, 0.25)' : 'rgba(30, 64, 175, 0.25)'}`
                                                }}>
                                                    {item.house_id === 'gredos' ? 'Gredos' : 'Valles'}
                                                </span>

                                                {/* Fecha */}
                                                <span style={{ fontSize: '0.82rem', fontWeight: 800, color: 'var(--color-text)' }}>
                                                    {formatDateSpanish(item.date)}
                                                </span>

                                                {/* Concepto */}
                                                <span style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--color-text)' }}>
                                                    {item.name}
                                                </span>

                                                {/* Ámbito */}
                                                <span style={{
                                                    fontSize: '0.7rem',
                                                    fontWeight: 600,
                                                    padding: '2px 7px',
                                                    borderRadius: '8px',
                                                    backgroundColor: 'rgba(0,0,0,0.04)',
                                                    color: 'var(--color-text-muted)'
                                                }}>
                                                    {item.applies_to === 'weekly' ? 'Solo Semanal' : item.applies_to === 'monthly' ? 'Solo Mensual' : 'Semanal y Mensual'}
                                                </span>

                                                {/* Estado Badge */}
                                                <span style={{
                                                    fontSize: '0.68rem',
                                                    fontWeight: 800,
                                                    padding: '2px 8px',
                                                    borderRadius: '12px',
                                                    backgroundColor: item.is_active ? '#ecfdf5' : '#f3f4f6',
                                                    color: item.is_active ? '#047857' : '#6b7280',
                                                    border: `1px solid ${item.is_active ? '#a7f3d0' : '#d1d5db'}`
                                                }}>
                                                    {item.is_active ? 'Activo' : 'Inactivo'}
                                                </span>
                                            </div>

                                            {/* Importe y Acciones */}
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                                <span style={{ fontSize: '0.92rem', fontWeight: 800, color: item.is_active ? 'var(--color-primary)' : 'var(--color-text-muted)' }}>
                                                    +{Number(item.amount).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                                                </span>

                                                <button
                                                    type="button"
                                                    disabled={supplementSaving || Boolean(supplementTogglingId)}
                                                    onClick={() => handleStartEditSupplement(item)}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: '0.25rem',
                                                        padding: '0.3rem 0.6rem',
                                                        backgroundColor: 'white',
                                                        color: 'var(--color-primary)',
                                                        border: '1px solid var(--color-border)',
                                                        borderRadius: '7px',
                                                        fontSize: '0.74rem',
                                                        fontWeight: 700,
                                                        cursor: (supplementSaving || Boolean(supplementTogglingId)) ? 'not-allowed' : 'pointer',
                                                        opacity: (supplementSaving || Boolean(supplementTogglingId)) ? 0.6 : 1
                                                    }}
                                                >
                                                    <Edit2 size={12} />
                                                    Editar
                                                </button>

                                                <button
                                                    type="button"
                                                    disabled={!serverSupplementWritesEnabled || supplementSaving || Boolean(supplementTogglingId)}
                                                    title={!serverSupplementWritesEnabled ? "Escrituras bloqueadas en el servidor para este entorno" : undefined}
                                                    onClick={() => handleToggleSupplementStatus(item.id)}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: '0.25rem',
                                                        padding: '0.3rem 0.6rem',
                                                        backgroundColor: item.is_active ? '#fffbeb' : '#ecfdf5',
                                                        color: item.is_active ? '#b45309' : '#047857',
                                                        border: `1px solid ${item.is_active ? '#fde68a' : '#a7f3d0'}`,
                                                        borderRadius: '7px',
                                                        fontSize: '0.74rem',
                                                        fontWeight: 700,
                                                        cursor: (!serverSupplementWritesEnabled || supplementSaving || Boolean(supplementTogglingId)) ? 'not-allowed' : 'pointer',
                                                        opacity: (!serverSupplementWritesEnabled || supplementSaving || (supplementTogglingId && supplementTogglingId !== item.id)) ? 0.6 : 1
                                                    }}
                                                >
                                                    {supplementTogglingId === item.id ? (
                                                        <>
                                                            <Loader2 size={11} className="animate-spin" />
                                                            Actualizando...
                                                        </>
                                                    ) : (
                                                        <>
                                                            {!serverSupplementWritesEnabled && <Lock size={11} />}
                                                            {item.is_active ? 'Desactivar' : 'Reactivar'}
                                                        </>
                                                    )}
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* 4. MASTER RATES CARD */}
                <div
                    className="card-master-rates glass-card"
                    style={{
                        padding: '1.25rem 1.5rem',
                        borderRadius: '20px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'var(--color-surface)',
                        width: '100%'
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setIsMasterRatesOpen(prev => !prev)}
                        aria-expanded={isMasterRatesOpen}
                        style={{
                            width: '100%',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                            flexWrap: 'wrap'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <Euro size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                Tarifas Maestras
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    padding: '3px 9px',
                                    borderRadius: '20px',
                                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                    color: 'var(--color-primary)',
                                    border: '1px solid rgba(46, 90, 53, 0.25)'
                                }}
                            >
                                {currentHouse?.name || selectedHouse}
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                            <span>{isMasterRatesOpen ? 'Ocultar sección' : 'Abrir sección'}</span>
                            {isMasterRatesOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                    </button>

                    {isMasterRatesOpen && (
                        <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', display: 'flex', flexDirection: 'column', gap: '1rem', width: '100%' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.85rem' }}>
                                <div>
                                    <label style={{ ...labelStyle, fontSize: '0.7rem' }}>Precio Base Noche (€)</label>
                                    <input type="number" value={masterNight} onChange={e => setMasterNight(e.target.value)} style={{ ...inputStyle, padding: '0.5rem 0.75rem' }} />
                                </div>
                                <div>
                                    <label style={{ ...labelStyle, fontSize: '0.7rem' }}>Oferta Semana (€)</label>
                                    <input type="number" value={masterWeekly} onChange={e => setMasterWeekly(e.target.value)} style={{ ...inputStyle, padding: '0.5rem 0.75rem' }} />
                                </div>
                                <div>
                                    <label style={{ ...labelStyle, fontSize: '0.7rem' }}>Oferta Mes (€)</label>
                                    <input type="number" value={masterMonthly} onChange={e => setMasterMonthly(e.target.value)} style={{ ...inputStyle, padding: '0.5rem 0.75rem' }} />
                                </div>
                            </div>
                            <button
                                onClick={handleSaveMasterRates}
                                disabled={saving}
                                style={{
                                    marginTop: '0.5rem',
                                    padding: '0.75rem',
                                    backgroundColor: 'white',
                                    color: 'var(--color-primary)',
                                    border: '2px solid var(--color-primary)',
                                    borderRadius: '12px',
                                    fontWeight: 800,
                                    fontSize: '0.85rem',
                                    cursor: 'pointer',
                                    transition: 'all 0.2s',
                                    opacity: saving ? 0.7 : 1
                                }}
                                onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--color-primary)'; e.currentTarget.style.color = 'white'; }}
                                onMouseOut={e => { e.currentTarget.style.backgroundColor = 'white'; e.currentTarget.style.color = 'var(--color-primary)'; }}
                            >Actualizar Tarifas Maestras</button>
                        </div>
                    )}
                </div>

                {/* 5. CONFIGURAR TARIFAS */}
                <div
                    className="card-config-rates glass-card"
                    style={{
                        padding: '1.25rem 1.5rem',
                        borderRadius: '20px',
                        border: '2px solid var(--color-primary-light)',
                        backgroundColor: 'var(--color-surface)',
                        width: '100%'
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setIsConfigRatesOpen(prev => !prev)}
                        aria-expanded={isConfigRatesOpen}
                        style={{
                            width: '100%',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                            flexWrap: 'wrap'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <Euro size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                                Configurar Tarifas
                            </span>
                            <span
                                style={{
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    padding: '3px 9px',
                                    borderRadius: '20px',
                                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                                    color: 'var(--color-primary)',
                                    border: '1px solid rgba(46, 90, 53, 0.25)'
                                }}
                            >
                                {currentHouse?.name || selectedHouse}
                            </span>
                            {selectedDate && !isBulkMode && (
                                <span
                                    style={{
                                        fontSize: '0.72rem',
                                        fontWeight: 700,
                                        padding: '3px 9px',
                                        borderRadius: '20px',
                                        backgroundColor: '#eff6ff',
                                        color: '#1d4ed8',
                                        border: '1px solid #bfdbfe'
                                    }}
                                >
                                    Día: {formatDateSpanish(selectedDate)}
                                </span>
                            )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.8rem' }}>
                            <span>{isConfigRatesOpen ? 'Ocultar sección' : 'Abrir sección'}</span>
                            {isConfigRatesOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                    </button>

                    {isConfigRatesOpen && (
                        <div style={{ marginTop: '1.15rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border-light)', width: '100%' }}>

                        <div style={{ display: 'flex', gap: '8px', backgroundColor: 'var(--color-surface)', padding: '6px', borderRadius: '14px', marginBottom: '1.5rem', border: '1px solid var(--color-border)' }}>
                            <button
                                onClick={() => setIsBulkMode(false)}
                                style={{
                                    flex: 1, padding: '10px', borderRadius: '10px', border: 'none', fontSize: '0.85rem', fontWeight: 800, cursor: 'pointer',
                                    backgroundColor: !isBulkMode ? 'var(--color-primary)' : 'transparent',
                                    color: !isBulkMode ? 'white' : 'var(--color-text-muted)',
                                    boxShadow: !isBulkMode ? '0 4px 12px rgba(30, 58, 138, 0.2)' : 'none',
                                    transition: 'all 0.3s'
                                }}
                            >Individual</button>
                            <button
                                onClick={() => setIsBulkMode(true)}
                                style={{
                                    flex: 1, padding: '10px', borderRadius: '10px', border: 'none', fontSize: '0.85rem', fontWeight: 800, cursor: 'pointer',
                                    backgroundColor: isBulkMode ? 'var(--color-primary)' : 'transparent',
                                    color: isBulkMode ? 'white' : 'var(--color-text-muted)',
                                    boxShadow: isBulkMode ? '0 4px 12px rgba(30, 58, 138, 0.2)' : 'none',
                                    transition: 'all 0.3s'
                                }}
                            >Masiva (Lotes)</button>
                        </div>

                        {!isBulkMode ? (
                            selectedDate ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                    <h4 style={{ fontSize: '0.8rem', color: 'var(--color-primary)', fontWeight: 800, textTransform: 'uppercase' }}>Día: {selectedDate}</h4>
                                    <div>
                                        <label style={labelStyle}><Euro size={14} /> Precio Noche Special (€)</label>
                                        <input
                                            type="number"
                                            value={price}
                                            onChange={e => setPrice(e.target.value)}
                                            placeholder="Ej: 220"
                                            style={inputStyle}
                                        />
                                        <p style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', marginTop: '4px' }}>Dejar vacío para usar precio estándar.</p>
                                    </div>

                                    <div>
                                        <label style={labelStyle}><Clock size={14} /> Mínimo de noches</label>
                                        <select value={minStay} onChange={e => setMinStay(e.target.value)} style={inputStyle}>
                                            {Array.from({ length: 30 }, (_, i) => i + 1).map(num => (
                                                <option key={num} value={num.toString()}>
                                                    {num} {num === 1 ? 'noche' : 'noches'}{num === 2 ? ' (Estándar)' : ''}{num === 3 ? ' (Puente)' : ''}{num === 4 ? ' (Largo)' : ''}{num === 7 ? ' (Semana)' : ''}{num === 15 ? ' (Quincena)' : ''}{num === 30 ? ' (Mes)' : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '12px', backgroundColor: 'rgba(239, 68, 68, 0.05)', borderRadius: '12px', border: '1px solid rgba(239, 68, 68, 0.1)' }}>
                                        <input
                                            type="checkbox"
                                            id="blocked"
                                            checked={isBlocked}
                                            onChange={e => setIsBlocked(e.target.checked)}
                                            style={{ width: '20px', height: '20px', accentColor: '#ef4444', cursor: 'pointer' }}
                                        />
                                        <label htmlFor="blocked" style={{ fontWeight: 700, color: '#ef4444', cursor: 'pointer', fontSize: '0.9rem' }}>Cerrar calendario este día</label>
                                    </div>

                                    <button
                                        onClick={handleSave}
                                        disabled={saving}
                                        style={{
                                            marginTop: '1rem',
                                            padding: '1rem',
                                            backgroundColor: 'var(--color-primary)',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: 'var(--radius-md)',
                                            fontWeight: 800,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '0.5rem',
                                            opacity: saving ? 0.7 : 1
                                        }}
                                    >
                                        <Save size={20} />
                                        {saving ? 'Guardando...' : 'Aplicar Cambios'}
                                    </button>

                                    <button
                                        onClick={handleDelete}
                                        disabled={saving}
                                        style={{
                                            padding: '0.75rem',
                                            backgroundColor: 'transparent',
                                            color: '#ef4444',
                                            border: '1px solid rgba(239, 68, 68, 0.2)',
                                            borderRadius: 'var(--radius-md)',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '0.5rem',
                                            fontSize: '0.85rem',
                                            transition: 'all 0.2s',
                                            opacity: saving ? 0.5 : 1
                                        }}
                                        onMouseOver={e => e.target.style.backgroundColor = 'rgba(239, 68, 68, 0.05)'}
                                        onMouseOut={e => e.target.style.backgroundColor = 'transparent'}
                                    >
                                        <Ban size={16} />
                                        Limpiar ajustes de este día
                                    </button>
                                </div>
                            ) : (
                                <div style={{ textAlign: 'center', padding: '2rem 0', color: 'var(--color-text-muted)' }}>
                                    <AlertTriangle size={48} style={{ opacity: 0.1, marginBottom: '1rem' }} />
                                    <p>Toca cualquier día para cambiar su precio o bloquearlo.</p>
                                </div>
                            )
                        ) : (
                            /* BULK EDITOR FORM */
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                <div>
                                    <label style={labelStyle}>Rango de fecha</label>
                                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                        <input type="date" value={bulkStart} onChange={e => setBulkStart(e.target.value)} style={{ ...inputStyle, padding: '0.5rem' }} />
                                        <span style={{ color: 'var(--color-text-muted)' }}>-</span>
                                        <input type="date" value={bulkEnd} onChange={e => setBulkEnd(e.target.value)} style={{ ...inputStyle, padding: '0.5rem' }} />
                                    </div>
                                </div>

                                <div>
                                    <label style={labelStyle}>Días de la semana</label>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                        {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((day, idx) => (
                                            <button
                                                key={day}
                                                onClick={() => {
                                                    const newDays = [...selectedWeekdays];
                                                    newDays[idx] = !newDays[idx];
                                                    setSelectedWeekdays(newDays);
                                                }}
                                                style={{
                                                    width: '32px', height: '32px', borderRadius: '8px', border: '1px solid var(--color-border)', fontSize: '0.75rem', fontWeight: 800, cursor: 'pointer',
                                                    backgroundColor: selectedWeekdays[idx] ? 'var(--color-primary)' : 'white',
                                                    color: selectedWeekdays[idx] ? 'white' : 'var(--color-text-muted)'
                                                }}
                                            >{day}</button>
                                        ))}
                                    </div>
                                </div>

                                <hr style={{ border: 'none', borderTop: '1px solid var(--color-border-light)', margin: '0.5rem 0' }} />

                                <div>
                                    <label style={labelStyle}><Euro size={14} /> Nuevo Precio (€)</label>
                                    <input type="number" value={bulkPrice} onChange={e => setBulkPrice(e.target.value)} placeholder="Ej: 210" style={inputStyle} />
                                </div>

                                <div>
                                    <label style={labelStyle}><Clock size={14} /> Mínimo de noches</label>
                                    <select value={bulkMinStay} onChange={e => setBulkMinStay(e.target.value)} style={inputStyle}>
                                        {Array.from({ length: 30 }, (_, i) => i + 1).map(num => (
                                            <option key={num} value={num.toString()}>
                                                {num} {num === 1 ? 'noche' : 'noches'}{num === 2 ? ' (Estándar)' : ''}{num === 3 ? ' (Puente)' : ''}{num === 4 ? ' (Largo)' : ''}{num === 7 ? ' (Semana)' : ''}{num === 15 ? ' (Quincena)' : ''}{num === 30 ? ' (Mes)' : ''}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '10px', backgroundColor: 'rgba(239, 68, 68, 0.05)', borderRadius: '12px', border: '1px solid rgba(239, 68, 68, 0.1)' }}>
                                    <input type="checkbox" id="bulkBlocked" checked={bulkIsBlocked} onChange={e => setBulkIsBlocked(e.target.checked)} style={{ width: '18px', height: '18px' }} />
                                    <label htmlFor="bulkBlocked" style={{ fontWeight: 700, color: '#ef4444', fontSize: '0.8rem' }}>Cerrar calendario</label>
                                </div>

                                <button
                                    onClick={handleBulkApply}
                                    disabled={saving}
                                    style={{
                                        marginTop: '0.5rem',
                                        padding: '1rem',
                                        backgroundColor: 'var(--color-primary)',
                                        color: 'white',
                                        border: 'none',
                                        borderRadius: 'var(--radius-md)',
                                        fontWeight: 800,
                                        cursor: 'pointer',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                                        opacity: saving ? 0.7 : 1
                                    }}
                                >
                                    <Save size={20} />
                                    {saving ? 'Procesando...' : 'Aplicar masivamente'}
                                </button>

                                <button
                                    onClick={handleBulkDelete}
                                    disabled={saving}
                                    style={{
                                        padding: '0.75rem',
                                        backgroundColor: 'transparent',
                                        color: '#ef4444',
                                        border: '1px solid rgba(239, 68, 68, 0.2)',
                                        borderRadius: 'var(--radius-md)',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                                        fontSize: '0.85rem',
                                        transition: 'all 0.2s',
                                        opacity: saving ? 0.5 : 1
                                    }}
                                    onMouseOver={e => e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.05)'}
                                    onMouseOut={e => e.currentTarget.style.backgroundColor = 'transparent'}
                                >
                                    <Ban size={16} />
                                    Borrar ajustes en este rango
                                </button>

                                <p style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>
                                    ⚠️ Esta acción sobrescribirá todos los ajustes existentes para los días seleccionados en ese rango.
                                </p>
                            </div>
                        )}
                        </div>
                    )}
                </div>
            </div>

            <AdminAuthModal
                isOpen={isAdminAuthModalOpen}
                onClose={() => setIsAdminAuthModalOpen(false)}
                onAuthenticated={handleAdminAuthenticated}
            />

            <style>{`
                .settings-management-grid {
                    display: flex;
                    flex-direction: column;
                    gap: 1.5rem;
                    width: 100%;
                }
                .card-config-rates,
                .card-base-seasons,
                .card-special-periods,
                .card-master-rates {
                    width: 100%;
                }
                .sp-compact-top-grid {
                    display: grid;
                    grid-template-columns: minmax(220px, 2fr) minmax(140px, 1fr) minmax(140px, 1fr);
                    gap: 0.65rem;
                    align-items: end;
                }
                .sp-common-toolbar {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    flex-wrap: wrap;
                    gap: 0.6rem;
                }
                .sp-common-controls {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 0.65rem;
                }
                @media (max-width: 768px) {
                    .sp-compact-top-grid {
                        grid-template-columns: 1fr;
                    }
                    .sp-common-controls {
                        width: 100%;
                        justify-content: flex-start;
                    }
                }
                .sim-controls-grid {
                    display: grid;
                    grid-template-columns: 1fr 1fr auto;
                    gap: 0.85rem;
                    align-items: end;
                }
                .sim-kpi-grid {
                    display: grid;
                    grid-template-columns: repeat(4, minmax(0, 1fr));
                    gap: 0.75rem;
                }
                .sim-nights-list {
                    display: grid;
                    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
                    gap: 0.5rem;
                    max-height: 280px;
                    overflow-y: auto;
                }
                @media (max-width: 1024px) {
                    .sim-controls-grid {
                        grid-template-columns: 1fr 1fr;
                    }
                    .sim-kpi-grid {
                        grid-template-columns: repeat(2, minmax(0, 1fr));
                    }
                }
                @media (max-width: 600px) {
                    .card-stay-simulator {
                        padding: 1rem !important;
                    }
                    .sim-controls-grid {
                        grid-template-columns: 1fr;
                    }
                    .sim-kpi-grid {
                        grid-template-columns: 1fr;
                    }
                    .sim-nights-list {
                        grid-template-columns: 1fr;
                    }
                }
                .cal-day:hover {
                    box-shadow: 0 4px 12px rgba(0,0,0,0.1);
                    transform: translateY(-2px);
                    z-index: 5;
                }
                .cal-day.override {
                    border-left: 4px solid var(--color-primary) !important;
                }
                .cal-day.blocked {
                    background-color: rgba(239, 68, 68, 0.05) !important;
                    border-color: rgba(239, 68, 68, 0.2) !important;
                    color: #ef4444;
                }
                .cal-day-price-mobile {
                    display: none;
                }
                .cal-day-price-pc {
                    display: block;
                }
                .cal-day-mobile-detail {
                    display: none;
                }
                .cal-day-pc-detail {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    width: 100%;
                }
                @media (max-width: 1024px) {
                    .cal-pricing-card {
                        padding: 0.85rem 0.4rem !important;
                    }
                    .cal-pricing-grid {
                        grid-template-columns: repeat(7, minmax(0, 1fr)) !important;
                        gap: 3px !important;
                    }
                    .cal-day-price-pc,
                    .cal-day-pc-detail {
                        display: none !important;
                    }
                    .cal-day-price-mobile {
                        display: block !important;
                        font-size: 0.78rem !important;
                    }
                    .cal-day-mobile-detail {
                        display: block !important;
                    }
                    .cal-day {
                        min-height: 56px !important;
                        padding: 3px 1px 2px !important;
                        min-width: 0 !important;
                    }
                    .cal-day.override {
                        border-left: 3px solid var(--color-primary) !important;
                    }
                    .cal-day-num {
                        font-size: 0.90rem !important;
                    }
                    .cal-ban-icon {
                        width: 10px !important;
                        height: 10px !important;
                    }
                    .cal-lock-icon {
                        width: 11px !important;
                        height: 11px !important;
                    }
                }
                @media (max-width: 480px) {
                    .cal-pricing-card {
                        padding: 0.65rem 0.2rem !important;
                    }
                    .cal-pricing-grid {
                        gap: 2px !important;
                    }
                    .cal-day {
                        min-height: 50px !important;
                        padding: 2px 1px 2px !important;
                        border-radius: 6px !important;
                    }
                    .cal-day.override {
                        border-left: 2.5px solid var(--color-primary) !important;
                    }
                    .cal-day-num {
                        font-size: 0.82rem !important;
                    }
                    .cal-day-price-mobile {
                        font-size: 0.70rem !important;
                    }
                    .cal-day-min-stay-mobile {
                        font-size: 0.60rem !important;
                    }
                    .cal-ban-icon {
                        width: 9px !important;
                        height: 9px !important;
                    }
                    .cal-lock-icon {
                        width: 10px !important;
                        height: 10px !important;
                    }
                }
            `}</style>
        </div>
    );
};

const btnNavStyle = {
    background: 'white',
    border: '1px solid var(--color-border)',
    color: 'var(--color-primary)',
    width: '36px',
    height: '36px',
    borderRadius: '10px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    transition: 'all 0.2s'
};

const labelStyle = {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '0.8rem',
    fontWeight: 700,
    color: 'var(--color-text-muted)',
    marginBottom: '8px',
    textTransform: 'uppercase',
    letterSpacing: '0.05em'
};

const inputStyle = {
    width: '100%',
    padding: '0.75rem 1rem',
    borderRadius: '12px',
    border: '1px solid var(--color-border)',
    fontSize: '1rem',
    color: 'var(--color-text)',
    outline: 'none',
    backgroundColor: 'white'
};

const simKpiCardStyle = {
    padding: '0.85rem 1rem',
    borderRadius: '14px',
    backgroundColor: 'white',
    border: '1px solid var(--color-border)',
    display: 'flex',
    flexDirection: 'column',
    gap: '0.2rem'
};

const simKpiLabelStyle = {
    fontSize: '0.72rem',
    fontWeight: 700,
    color: 'var(--color-text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.04em'
};

const simKpiValueStyle = {
    fontSize: '1.1rem',
    fontWeight: 800,
    color: 'var(--color-text)'
};

const simKpiSubStyle = {
    fontSize: '0.74rem',
    color: 'var(--color-text-muted)',
    fontWeight: 500
};

const simConflictBadgeStyle = {
    fontSize: '0.68rem',
    fontWeight: 700,
    padding: '2px 6px',
    borderRadius: '6px',
    backgroundColor: '#fee2e2',
    color: '#991b1b',
    border: '1px solid #fca5a5'
};

// ============================================================================
// P7-C6 — Pure Helpers for Special Period Daily Rates Editor
// ============================================================================

export const FIXED_NATIONAL_HOLIDAYS_ES = {
    '01-01': 'Año Nuevo',
    '01-06': 'Reyes',
    '05-01': 'Fiesta del Trabajo',
    '08-15': 'Asunción',
    '10-12': 'Fiesta Nacional',
    '11-01': 'Todos los Santos',
    '12-06': 'Constitución',
    '12-08': 'Inmaculada',
    '12-25': 'Navidad'
};

const WEEKDAY_SHORT_LABELS_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MAX_SPECIAL_PERIOD_DAYS = 120;

function isValidSpecialISODate(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return false;
    }
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

export function generateSpecialPeriodDates(startDate, endDate) {
    if (!isValidSpecialISODate(startDate) || !isValidSpecialISODate(endDate)) {
        return [];
    }
    if (endDate < startDate) {
        return [];
    }

    const [y1, m1, d1] = startDate.split('-').map(Number);
    const [y2, m2, d2] = endDate.split('-').map(Number);
    const startUTC = Date.UTC(y1, m1 - 1, d1);
    const endUTC = Date.UTC(y2, m2 - 1, d2);
    const totalDays = Math.round((endUTC - startUTC) / 86400000) + 1;

    if (totalDays < 1 || totalDays > MAX_SPECIAL_PERIOD_DAYS) {
        return [];
    }

    const result = [];
    for (let i = 0; i < totalDays; i++) {
        const dt = new Date(startUTC + i * 86400000);
        const yyyy = dt.getUTCFullYear();
        const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(dt.getUTCDate()).padStart(2, '0');
        result.push(`${yyyy}-${mm}-${dd}`);
    }
    return result;
}

export function getSpecialDayMeta(dateStr) {
    if (!isValidSpecialISODate(dateStr)) {
        return {
            dateStr: String(dateStr || ''),
            shortDate: '',
            fullDateSpanish: '',
            dayOfWeek: -1,
            weekdayLabel: '',
            isFriday: false,
            isSaturday: false,
            isWeekend: false,
            holidayName: null
        };
    }
    const [year, month, day] = dateStr.split('-').map(Number);
    const localDate = new Date(year, month - 1, day);
    const dayOfWeek = localDate.getDay();
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const mmdd = `${mm}-${dd}`;

    return {
        dateStr,
        shortDate: `${dd}/${mm}`,
        fullDateSpanish: `${dd}/${mm}/${year}`,
        dayOfWeek,
        weekdayLabel: WEEKDAY_SHORT_LABELS_ES[dayOfWeek] || '',
        isFriday: dayOfWeek === 5,
        isSaturday: dayOfWeek === 6,
        isWeekend: dayOfWeek === 5 || dayOfWeek === 6,
        holidayName: FIXED_NATIONAL_HOLIDAYS_ES[mmdd] || null
    };
}

export function createInitialSpecialPeriodForm() {
    return {
        name: '',
        start_date: '',
        end_date: '',
        price_per_night: '',
        min_stay: '1',
        daily_rates: {}
    };
}

export function createEditSpecialPeriodForm(period) {
    if (!period || typeof period !== 'object') {
        return createInitialSpecialPeriodForm();
    }

    const commonPrice = period.price_per_night !== undefined && period.price_per_night !== null
        ? String(period.price_per_night)
        : '';
    const commonMinStay = period.min_stay !== undefined && period.min_stay !== null
        ? String(period.min_stay)
        : '';

    const dates = generateSpecialPeriodDates(period.start_date || '', period.end_date || '');
    const rawDaily = (period.daily_rates && typeof period.daily_rates === 'object' && !Array.isArray(period.daily_rates))
        ? period.daily_rates
        : null;

    const dailyRates = {};
    for (const d of dates) {
        const hasDayEntry = Boolean(
            rawDaily &&
            Object.prototype.hasOwnProperty.call(rawDaily, d) &&
            rawDaily[d] &&
            typeof rawDaily[d] === 'object' &&
            !Array.isArray(rawDaily[d])
        );
        const existingDay = hasDayEntry ? rawDaily[d] : null;

        let dayPrice = commonPrice;
        if (existingDay) {
            if (existingDay.price === null) {
                dayPrice = ''; // Explicit null in daily_rates skips commonPrice and inherits from Season/Master
            } else if (existingDay.price !== undefined) {
                dayPrice = String(existingDay.price);
            }
        }

        let dayMinStay = commonMinStay;
        if (existingDay) {
            if (existingDay.min_stay === null) {
                dayMinStay = ''; // Explicit null in daily_rates skips commonMinStay and inherits from Season/Default
            } else if (existingDay.min_stay !== undefined) {
                dayMinStay = String(existingDay.min_stay);
            }
        }

        dailyRates[d] = {
            price: dayPrice,
            min_stay: dayMinStay
        };
    }

    return {
        name: period.name || '',
        start_date: period.start_date || '',
        end_date: period.end_date || '',
        price_per_night: commonPrice,
        min_stay: commonMinStay,
        daily_rates: dailyRates
    };
}

export function applySpecialPeriodDateChange(prevForm, field, newValue, confirmFn = () => true) {
    const safePrev = prevForm || createInitialSpecialPeriodForm();
    const nextStart = field === 'start_date' ? newValue : safePrev.start_date;
    const nextEnd = field === 'end_date' ? newValue : safePrev.end_date;

    const prevDaily = (safePrev.daily_rates && typeof safePrev.daily_rates === 'object')
        ? safePrev.daily_rates
        : {};
    const prevDates = Object.keys(prevDaily).sort();

    const newDates = generateSpecialPeriodDates(nextStart, nextEnd);
    const newDatesSet = new Set(newDates);
    const discardedDates = prevDates.filter(d => !newDatesSet.has(d));

    if (discardedDates.length > 0) {
        const formattedList = discardedDates
            .map(d => {
                const [y, m, day] = d.split('-');
                return `${day}/${m}/${y}`;
            })
            .join(', ');
        const msg = `Al modificar las fechas se descartará la configuración diaria de ${discardedDates.length} ${discardedDates.length === 1 ? 'día' : 'días'} (${formattedList}).\n\n¿Deseas continuar?`;
        if (!confirmFn(msg)) {
            return {
                updated: false,
                form: safePrev,
                discardedDates
            };
        }
    }

    const commonPrice = String(safePrev.price_per_night ?? '');
    const commonMinStay = String(safePrev.min_stay ?? '');
    const nextDaily = {};

    for (const d of newDates) {
        if (prevDaily[d] && typeof prevDaily[d] === 'object') {
            nextDaily[d] = {
                price: prevDaily[d].price === null ? '' : String(prevDaily[d].price ?? commonPrice),
                min_stay: prevDaily[d].min_stay === null ? '' : String(prevDaily[d].min_stay ?? commonMinStay)
            };
        } else {
            nextDaily[d] = {
                price: commonPrice,
                min_stay: commonMinStay
            };
        }
    }

    return {
        updated: true,
        form: {
            ...safePrev,
            [field]: newValue,
            daily_rates: nextDaily
        },
        discardedDates
    };
}

export function applySpecialPeriodCommonValueChange(prevForm, field, newValue) {
    const safePrev = prevForm || createInitialSpecialPeriodForm();
    const prevCommonValue = String(safePrev[field] ?? '');
    const nextCommonValue = String(newValue ?? '');
    const dailyKey = field === 'price_per_night' ? 'price' : 'min_stay';

    const prevDaily = (safePrev.daily_rates && typeof safePrev.daily_rates === 'object')
        ? safePrev.daily_rates
        : {};
    const nextDaily = {};

    for (const dateStr of Object.keys(prevDaily)) {
        const currentEntry = prevDaily[dateStr] || {};
        const currentVal = String(currentEntry[dailyKey] ?? '');
        const shouldSync = currentVal === prevCommonValue;
        nextDaily[dateStr] = {
            ...currentEntry,
            [dailyKey]: shouldSync ? nextCommonValue : currentVal
        };
    }

    return {
        ...safePrev,
        [field]: nextCommonValue,
        daily_rates: nextDaily
    };
}

export function hasCustomizedSpecialDailyRates(dailyRates, commonPrice, commonMinStay) {
    if (!dailyRates || typeof dailyRates !== 'object') return false;
    const dates = Object.keys(dailyRates);
    if (dates.length === 0) return false;

    const cPriceTrim = String(commonPrice ?? '').trim();
    const cMinStayTrim = String(commonMinStay ?? '').trim();
    const cPriceNum = Number(cPriceTrim);
    const cMinStayNum = Number(cMinStayTrim);

    for (const d of dates) {
        const entry = dailyRates[d];
        if (!entry || typeof entry !== 'object') continue;

        const dPriceStr = String(entry.price ?? '').trim();
        const dMinStayStr = String(entry.min_stay ?? '').trim();

        if (dPriceStr !== '' && cPriceTrim !== '') {
            if (Number(dPriceStr) !== cPriceNum) return true;
        } else if (dPriceStr !== cPriceTrim) {
            return true;
        }

        if (dMinStayStr !== '' && cMinStayTrim !== '') {
            if (Number(dMinStayStr) !== cMinStayNum) return true;
        } else if (dMinStayStr !== cMinStayTrim) {
            return true;
        }
    }
    return false;
}

export function applyCommonValuesToAllSpecialDays(prevForm, confirmFn = () => true) {
    const safePrev = prevForm || createInitialSpecialPeriodForm();
    const dates = generateSpecialPeriodDates(safePrev.start_date, safePrev.end_date);
    if (dates.length === 0) {
        return { applied: false, form: safePrev };
    }

    const hasCustom = hasCustomizedSpecialDailyRates(
        safePrev.daily_rates,
        safePrev.price_per_night,
        safePrev.min_stay
    );

    if (hasCustom) {
        const confirmed = confirmFn(
            'Existen días con precios o estancias mínimas personalizados distintos de los valores comunes.\n\n¿Seguro que quieres sobrescribir todos los días con los valores comunes?'
        );
        if (!confirmed) {
            return { applied: false, form: safePrev };
        }
    }

    const commonPrice = String(safePrev.price_per_night ?? '');
    const commonMinStay = String(safePrev.min_stay ?? '');
    const nextDaily = {};
    for (const d of dates) {
        nextDaily[d] = {
            price: commonPrice,
            min_stay: commonMinStay
        };
    }

    return {
        applied: true,
        form: {
            ...safePrev,
            daily_rates: nextDaily
        }
    };
}

export function updateSingleSpecialDayRate(prevForm, dateStr, key, value) {
    const safePrev = prevForm || createInitialSpecialPeriodForm();
    const prevDaily = (safePrev.daily_rates && typeof safePrev.daily_rates === 'object')
        ? safePrev.daily_rates
        : {};
    const prevEntry = prevDaily[dateStr] || {
        price: String(safePrev.price_per_night ?? ''),
        min_stay: String(safePrev.min_stay ?? '')
    };

    return {
        ...safePrev,
        daily_rates: {
            ...prevDaily,
            [dateStr]: {
                ...prevEntry,
                [key]: value === null ? '' : String(value ?? '')
            }
        }
    };
}

export function resolveSpecialDayInheritancePreview({
    dateStr,
    houseId,
    house = null,
    pricingSeasons = [],
    calendarSettings = [],
    defaultMinStay = 2
} = {}) {
    const meta = getSpecialDayMeta(dateStr);
    const safeSeasons = Array.isArray(pricingSeasons) ? pricingSeasons : [];
    const safeSettings = Array.isArray(calendarSettings) ? calendarSettings : [];

    const season = safeSeasons.find(
        s => s && s.house_id === houseId && s.start_date <= dateStr && dateStr <= s.end_date
    );

    let inheritedPrice = null;
    let inheritedPriceSource = 'none';
    let inheritedPriceLabel = 'Sin tarifa';
    let inheritedPriceShortLabel = 'Sin tarifa';

    let inheritedMinStay = defaultMinStay;
    let inheritedMinStaySource = 'default';
    let inheritedMinStayLabel = 'Por defecto';

    if (season) {
        const rawSeasonPrice = meta.isWeekend ? season.price_weekend : season.price_weekday;
        const seasonPriceNum = Number(rawSeasonPrice);
        if (rawSeasonPrice !== null && rawSeasonPrice !== undefined && rawSeasonPrice !== '' && !Number.isNaN(seasonPriceNum) && Number.isFinite(seasonPriceNum) && seasonPriceNum > 0) {
            inheritedPrice = seasonPriceNum;
            inheritedPriceSource = 'season';
            inheritedPriceLabel = meta.isWeekend ? 'Temporada (Vie–Sáb)' : 'Temporada (Dom–Jue)';
            inheritedPriceShortLabel = meta.isWeekend ? 'Vie–Sáb' : 'Dom–Jue';
        }

        const seasonMinStayNum = Number(season.min_stay);
        if (season.min_stay !== null && season.min_stay !== undefined && season.min_stay !== '' && !Number.isNaN(seasonMinStayNum) && Number.isInteger(seasonMinStayNum) && seasonMinStayNum >= 1) {
            inheritedMinStay = seasonMinStayNum;
            inheritedMinStaySource = 'season';
            inheritedMinStayLabel = 'Temporada';
        }
    }

    if (inheritedPrice === null && house && (!house.id || house.id === houseId)) {
        const masterPriceNum = Number(house.price_night);
        if (house.price_night !== null && house.price_night !== undefined && house.price_night !== '' && !Number.isNaN(masterPriceNum) && Number.isFinite(masterPriceNum) && masterPriceNum > 0) {
            inheritedPrice = masterPriceNum;
            inheritedPriceSource = 'master';
            inheritedPriceLabel = 'Tarifa Maestra';
            inheritedPriceShortLabel = 'Maestra';
        }
    }

    const setting = safeSettings.find(
        s => s && s.house_id === houseId && s.date === dateStr
    );
    const manualPriceNum = setting && setting.price_override !== null && setting.price_override !== undefined && setting.price_override !== ''
        ? Number(setting.price_override)
        : NaN;
    const manualPrice = (!Number.isNaN(manualPriceNum) && Number.isFinite(manualPriceNum) && manualPriceNum > 0)
        ? manualPriceNum
        : null;

    const manualMinStayNum = setting && setting.min_stay !== null && setting.min_stay !== undefined && setting.min_stay !== ''
        ? Number(setting.min_stay)
        : NaN;
    const manualMinStay = (!Number.isNaN(manualMinStayNum) && Number.isInteger(manualMinStayNum) && manualMinStayNum >= 1)
        ? manualMinStayNum
        : null;

    const isBlockedManual = Boolean(setting?.is_blocked === true);
    const hasManualOverride = Boolean(manualPrice !== null || manualMinStay !== null || isBlockedManual);

    return {
        dateStr,
        isWeekend: meta.isWeekend,
        inheritedPrice,
        inheritedPriceSource,
        inheritedPriceLabel,
        inheritedPriceShortLabel,
        inheritedMinStay,
        inheritedMinStaySource,
        inheritedMinStayLabel,
        manualPrice,
        manualMinStay,
        isBlockedManual,
        hasManualOverride
    };
}

export function getSpecialPeriodManualOverridesSummary({
    startDate,
    endDate,
    houseId,
    calendarSettings = []
} = {}) {
    if (!isValidSpecialISODate(startDate) || !isValidSpecialISODate(endDate) || endDate < startDate) {
        return { count: 0, dates: [], shortLabel: null, message: null };
    }
    const safeSettings = Array.isArray(calendarSettings) ? calendarSettings : [];
    const matching = safeSettings
        .filter(s => {
            if (!s || s.house_id !== houseId || !s.date) return false;
            if (s.date < startDate || s.date > endDate) return false;
            const hasPrice = s.price_override !== null && s.price_override !== undefined && s.price_override !== '' && Number(s.price_override) > 0;
            const hasMinStay = s.min_stay !== null && s.min_stay !== undefined && s.min_stay !== '' && Number.isInteger(Number(s.min_stay)) && Number(s.min_stay) >= 1;
            const hasBlock = s.is_blocked === true;
            return hasPrice || hasMinStay || hasBlock;
        })
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));

    if (matching.length === 0) {
        return { count: 0, dates: [], shortLabel: null, message: null };
    }

    const dates = matching.map(m => m.date);
    const previewDates = dates
        .slice(0, 4)
        .map(d => {
            const [y, m, day] = d.split('-');
            return `${day}/${m}/${y}`;
        })
        .join(', ') + (dates.length > 4 ? ` y ${dates.length - 4} más` : '');

    return {
        count: matching.length,
        dates,
        shortLabel: `${matching.length} ${matching.length === 1 ? 'día con ajuste manual' : 'días con ajuste manual'}`,
        message: `Existen ajustes diarios manuales en Configurar Tarifas para ${matching.length} ${matching.length === 1 ? 'día' : 'días'} de este rango (${previewDates}) que tienen prioridad sobre el Periodo Especial y sus valores heredados.`
    };
}

export function validateAndBuildSpecialPeriodPayload({
    form,
    houseId,
    existingPeriods = [],
    editingId = null
}) {
    if (!form || typeof form !== 'object') {
        return { valid: false, error: 'Datos del formulario no válidos.', payload: null };
    }

    const nameTrimmed = String(form.name ?? '').trim();
    if (!nameTrimmed) {
        return { valid: false, error: 'Por favor indica un nombre para el periodo especial.', payload: null };
    }
    if (nameTrimmed.length > 100) {
        return { valid: false, error: 'El nombre del periodo especial no puede superar los 100 caracteres.', payload: null };
    }

    if (!form.start_date || !form.end_date) {
        return { valid: false, error: 'Por favor selecciona las fechas de inicio y fin.', payload: null };
    }
    if (!isValidSpecialISODate(form.start_date) || !isValidSpecialISODate(form.end_date)) {
        return { valid: false, error: 'Las fechas de inicio y fin deben ser fechas válidas (YYYY-MM-DD).', payload: null };
    }
    if (form.end_date < form.start_date) {
        return { valid: false, error: 'La fecha de fin no puede ser anterior a la de inicio.', payload: null };
    }

    // Validación de precio común: vacío / null significa heredar (null); nunca convertir en 0
    const rawCommonPrice = form.price_per_night;
    let commonPrice = null;
    if (rawCommonPrice !== '' && rawCommonPrice !== null && rawCommonPrice !== undefined) {
        if (typeof rawCommonPrice === 'boolean' || (typeof rawCommonPrice === 'string' && rawCommonPrice.trim() === '')) {
            if (typeof rawCommonPrice === 'boolean') {
                return { valid: false, error: 'El precio común por noche debe ser un número mayor que 0 o dejarse vacío para heredar.', payload: null };
            }
        } else {
            const pNum = Number(rawCommonPrice);
            if (Number.isNaN(pNum) || !Number.isFinite(pNum) || pNum <= 0) {
                return { valid: false, error: 'El precio común por noche debe ser un número mayor que 0 o dejarse vacío para heredar.', payload: null };
            }
            commonPrice = pNum;
        }
    }

    // Validación de estancia mínima común: vacía / null significa heredar (null); nunca convertir en 0
    const rawCommonMinStay = form.min_stay;
    let commonMinStay = null;
    if (rawCommonMinStay !== '' && rawCommonMinStay !== null && rawCommonMinStay !== undefined) {
        if (typeof rawCommonMinStay === 'boolean' || (typeof rawCommonMinStay === 'string' && rawCommonMinStay.trim() === '')) {
            if (typeof rawCommonMinStay === 'boolean') {
                return { valid: false, error: 'La estancia mínima común debe ser un número entero mayor o igual a 1 o dejarse vacía para heredar.', payload: null };
            }
        } else {
            const msNum = Number(rawCommonMinStay);
            if (Number.isNaN(msNum) || !Number.isInteger(msNum) || msNum < 1) {
                return { valid: false, error: 'La estancia mínima común debe ser un número entero mayor o igual a 1 o dejarse vacía para heredar.', payload: null };
            }
            commonMinStay = msNum;
        }
    }

    // Comprobación preventiva de solapamiento con otros periodos especiales de la misma casa
    const safePeriods = Array.isArray(existingPeriods) ? existingPeriods : [];
    const overlapping = safePeriods.find(p =>
        p &&
        p.house_id === houseId &&
        p.id !== editingId &&
        form.start_date <= p.end_date &&
        form.end_date >= p.start_date
    );
    if (overlapping) {
        return {
            valid: false,
            error: 'Las fechas indicadas se solapan con otro Periodo Especial existente para esta casa.',
            payload: null
        };
    }

    const dates = generateSpecialPeriodDates(form.start_date, form.end_date);
    if (dates.length === 0) {
        return {
            valid: false,
            error: `El intervalo del periodo especial no es válido o supera el máximo permitido (${MAX_SPECIAL_PERIOD_DAYS} días).`,
            payload: null
        };
    }

    const normalizedDailyRates = {};
    for (const dateStr of dates) {
        const meta = getSpecialDayMeta(dateStr);
        const entry = form.daily_rates?.[dateStr];
        if (!entry || typeof entry !== 'object') {
            return {
                valid: false,
                error: `Falta la configuración diaria para el día ${meta.fullDateSpanish}.`,
                payload: null
            };
        }

        const rawPrice = entry.price;
        let dayPrice = null;
        if (rawPrice !== '' && rawPrice !== null && rawPrice !== undefined) {
            if (typeof rawPrice === 'boolean' || (typeof rawPrice === 'string' && rawPrice.trim() === '')) {
                if (typeof rawPrice === 'boolean') {
                    return {
                        valid: false,
                        error: `El precio del día ${meta.fullDateSpanish} debe ser un número mayor que 0 o dejarse vacío para heredar.`,
                        payload: null
                    };
                }
            } else {
                const priceNum = Number(rawPrice);
                if (Number.isNaN(priceNum) || !Number.isFinite(priceNum) || priceNum <= 0) {
                    return {
                        valid: false,
                        error: `El precio del día ${meta.fullDateSpanish} debe ser un número mayor que 0 o dejarse vacío para heredar.`,
                        payload: null
                    };
                }
                dayPrice = priceNum;
            }
        }

        const rawMinStay = entry.min_stay;
        let dayMinStay = null;
        if (rawMinStay !== '' && rawMinStay !== null && rawMinStay !== undefined) {
            if (typeof rawMinStay === 'boolean' || (typeof rawMinStay === 'string' && rawMinStay.trim() === '')) {
                if (typeof rawMinStay === 'boolean') {
                    return {
                        valid: false,
                        error: `La estancia mínima del día ${meta.fullDateSpanish} debe ser un número entero mayor o igual a 1 o dejarse vacía para heredar.`,
                        payload: null
                    };
                }
            } else {
                const minStayNum = Number(rawMinStay);
                if (Number.isNaN(minStayNum) || !Number.isInteger(minStayNum) || minStayNum < 1) {
                    return {
                        valid: false,
                        error: `La estancia mínima del día ${meta.fullDateSpanish} debe ser un número entero mayor o igual a 1 o dejarse vacía para heredar.`,
                        payload: null
                    };
                }
                dayMinStay = minStayNum;
            }
        }

        normalizedDailyRates[dateStr] = {
            price: dayPrice,
            min_stay: dayMinStay
        };
    }

    const hasAnyActiveDailyRule = Object.values(normalizedDailyRates).some(
        d => d.price !== null || d.min_stay !== null
    );
    if (!hasAnyActiveDailyRule) {
        return {
            valid: false,
            error: 'No se puede guardar un periodo especial completamente vacío: indica al menos un precio por noche o una estancia mínima.',
            payload: null
        };
    }

    const payload = {
        name: nameTrimmed,
        start_date: form.start_date,
        end_date: form.end_date,
        price_per_night: commonPrice,
        min_stay: commonMinStay,
        daily_rates: normalizedDailyRates
    };

    if (!editingId) {
        payload.house_id = houseId;
    }

    return {
        valid: true,
        error: null,
        payload
    };
}

export function chunkSpecialPeriodDays(days, maxColumns = 7) {
    if (!Array.isArray(days) || days.length === 0) return [];
    const rawLimit = (maxColumns !== undefined && maxColumns !== null) ? Number(maxColumns) : 7;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(7, Math.floor(rawLimit))) : 7;
    const rows = [];
    for (let i = 0; i < days.length; i += limit) {
        rows.push(days.slice(i, i + limit));
    }
    return rows;
}

export const splitSpecialPeriodDaysIntoRows = chunkSpecialPeriodDays;

export function calculateResponsiveSpecialPeriodColumns(viewportWidth) {
    if (!viewportWidth || viewportWidth >= 768) return 7;
    if (viewportWidth >= 620) return 6;
    if (viewportWidth >= 500) return 5;
    if (viewportWidth >= 380) return 4;
    return 3;
}

export function summarizeSpecialPeriodRates(period, { pricingSeasons = [], house = null, defaultMinStay = 2 } = {}) {
    if (!period || typeof period !== 'object') {
        return {
            minPrice: null,
            maxPrice: null,
            minStayMin: null,
            minStayMax: null,
            hasVariablePrices: false,
            hasVariableMinStay: false,
            priceLabel: 'Heredado (Temporada)',
            minStayLabel: 'Heredada (Temporada)',
            days: []
        };
    }

    const headerPrice = (
        period.price_per_night !== null &&
        period.price_per_night !== undefined &&
        period.price_per_night !== '' &&
        Number(period.price_per_night) > 0
    )
        ? Number(period.price_per_night)
        : null;

    const headerMinStay = (
        period.min_stay !== null &&
        period.min_stay !== undefined &&
        period.min_stay !== '' &&
        Number.isInteger(Number(period.min_stay)) &&
        Number(period.min_stay) >= 1
    )
        ? Number(period.min_stay)
        : null;

    const dates = generateSpecialPeriodDates(period.start_date || '', period.end_date || '');
    const rawDaily = (period.daily_rates && typeof period.daily_rates === 'object' && !Array.isArray(period.daily_rates))
        ? period.daily_rates
        : null;

    if (dates.length === 0) {
        return {
            minPrice: headerPrice,
            maxPrice: headerPrice,
            minStayMin: headerMinStay,
            minStayMax: headerMinStay,
            hasVariablePrices: false,
            hasVariableMinStay: false,
            priceLabel: headerPrice !== null ? `${headerPrice} €` : 'Heredado (Temporada)',
            minStayLabel: headerMinStay !== null
                ? `${headerMinStay} ${headerMinStay === 1 ? 'noche' : 'noches'}`
                : 'Heredada (Temporada)',
            days: []
        };
    }

    const days = dates.map(dateStr => {
        const meta = getSpecialDayMeta(dateStr);
        const hasDayEntry = Boolean(
            rawDaily &&
            Object.prototype.hasOwnProperty.call(rawDaily, dateStr) &&
            rawDaily[dateStr] &&
            typeof rawDaily[dateStr] === 'object' &&
            !Array.isArray(rawDaily[dateStr])
        );
        const entry = hasDayEntry ? rawDaily[dateStr] : null;

        let p = headerPrice;
        if (entry) {
            if (entry.price === null) {
                p = null;
            } else if (entry.price !== undefined && Number(entry.price) > 0) {
                p = Number(entry.price);
            }
        }

        let ms = headerMinStay;
        if (entry) {
            if (entry.min_stay === null) {
                ms = null;
            } else if (entry.min_stay !== undefined && Number.isInteger(Number(entry.min_stay)) && Number(entry.min_stay) >= 1) {
                ms = Number(entry.min_stay);
            }
        }

        const preview = resolveSpecialDayInheritancePreview({
            dateStr,
            houseId: period.house_id,
            house,
            pricingSeasons,
            defaultMinStay
        });

        return {
            ...meta,
            price: p,
            min_stay: ms,
            isPriceInherited: p === null,
            isMinStayInherited: ms === null,
            effectiveRefPrice: p !== null ? p : preview.inheritedPrice,
            effectiveRefMinStay: ms !== null ? ms : preview.inheritedMinStay
        };
    });

    const explicitPrices = days.filter(d => d.price !== null).map(d => d.price);
    const explicitMinStays = days.filter(d => d.min_stay !== null).map(d => d.min_stay);

    const minPrice = explicitPrices.length > 0 ? Math.min(...explicitPrices) : null;
    const maxPrice = explicitPrices.length > 0 ? Math.max(...explicitPrices) : null;
    const minStayMin = explicitMinStays.length > 0 ? Math.min(...explicitMinStays) : null;
    const minStayMax = explicitMinStays.length > 0 ? Math.max(...explicitMinStays) : null;

    const hasMixedPrices = explicitPrices.length > 0 && explicitPrices.length < days.length;
    const hasMixedMinStay = explicitMinStays.length > 0 && explicitMinStays.length < days.length;

    const hasVariablePrices = hasMixedPrices || (minPrice !== null && maxPrice !== null && minPrice !== maxPrice);
    const hasVariableMinStay = hasMixedMinStay || (minStayMin !== null && minStayMax !== null && minStayMin !== maxStayOrMin(minStayMin, minStayMax));

    function maxStayOrMin(a, b) {
        return b;
    }

    let priceLabel = '';
    if (explicitPrices.length === days.length) {
        priceLabel = minPrice !== maxPrice
            ? `De ${minPrice} € a ${maxPrice} €`
            : `${minPrice} €`;
    } else if (explicitPrices.length === 0) {
        const refPrices = days.map(d => d.effectiveRefPrice).filter(v => v !== null);
        if (refPrices.length > 0 && (Array.isArray(pricingSeasons) && pricingSeasons.length > 0 || house)) {
            const rMin = Math.min(...refPrices);
            const rMax = Math.max(...refPrices);
            priceLabel = rMin !== rMax
                ? `Heredado (${rMin}–${rMax} €)`
                : `Heredado (${rMin} €)`;
        } else {
            priceLabel = 'Heredado (Temporada)';
        }
    } else {
        priceLabel = minPrice !== maxPrice
            ? `De ${minPrice} € a ${maxPrice} € + heredado`
            : `${minPrice} € + heredado`;
    }

    let minStayLabel = '';
    if (explicitMinStays.length === days.length) {
        minStayLabel = minStayMin !== minStayMax
            ? `De ${minStayMin} a ${minStayMax} noches`
            : `${minStayMin} ${minStayMin === 1 ? 'noche' : 'noches'}`;
    } else if (explicitMinStays.length === 0) {
        const refStays = days.map(d => d.effectiveRefMinStay).filter(v => v !== null);
        if (refStays.length > 0 && Array.isArray(pricingSeasons) && pricingSeasons.length > 0) {
            const sMin = Math.min(...refStays);
            const sMax = Math.max(...refStays);
            minStayLabel = sMin !== sMax
                ? `Heredada (${sMin}–${sMax}n)`
                : `Heredada (${sMin}n)`;
        } else {
            minStayLabel = 'Heredada (Temporada)';
        }
    } else {
        minStayLabel = minStayMin !== minStayMax
            ? `De ${minStayMin} a ${minStayMax}n + heredada`
            : `${minStayMin}n + heredada`;
    }

    return {
        minPrice,
        maxPrice,
        minStayMin,
        minStayMax,
        hasVariablePrices,
        hasVariableMinStay,
        priceLabel,
        minStayLabel,
        days
    };
}

// ============================================================================
// P7-C8B — Pure Helpers for Collapsible Pricing Sections
// ============================================================================

export const PRICING_SECTIONS_ORDER = [
    'simulator',
    'base_seasons',
    'special_periods',
    'master_rates',
    'config_rates'
];

export function createInitialPricingSectionsState() {
    return {
        simulator: false,
        base_seasons: false,
        special_periods: false,
        master_rates: false,
        config_rates: false
    };
}

export function togglePricingSectionState(prevState, sectionKey) {
    const safePrev = prevState || createInitialPricingSectionsState();
    if (!Object.prototype.hasOwnProperty.call(safePrev, sectionKey)) {
        return safePrev;
    }
    return {
        ...safePrev,
        [sectionKey]: !safePrev[sectionKey]
    };
}

export function applyCalendarDateSelection(dateStr, setting) {
    return {
        selectedDate: dateStr,
        price: setting?.price_override || '',
        minStay: setting?.min_stay || '2',
        isBlocked: setting?.is_blocked || false,
        isConfigRatesOpen: true
    };
}

// ============================================================================
// P7-C9B — Pure Helpers for Grouping Special Periods by Real Pricing Seasons
// ============================================================================

export function isSpecialSeasonGroupOpen(openGroupsState, groupKey) {
    if (!openGroupsState || typeof openGroupsState !== 'object') {
        return false; // Inicialmente CERRADOS por defecto
    }
    return Boolean(openGroupsState[groupKey] === true);
}

export function toggleSpecialSeasonGroupState(prevOpenState, groupKey) {
    const safePrev = (prevOpenState && typeof prevOpenState === 'object') ? prevOpenState : {};
    if (!groupKey) return safePrev;
    const currentlyOpen = Boolean(safePrev[groupKey] === true);
    return {
        ...safePrev,
        [groupKey]: !currentlyOpen
    };
}

export function groupSpecialPeriodsBySeason({
    periods = [],
    seasons = [],
    todayStr = ''
} = {}) {
    const safePeriods = (Array.isArray(periods) ? periods : [])
        .filter(p => p && typeof p === 'object' && p.start_date && p.end_date)
        .slice()
        .sort((a, b) => {
            const cmp = String(a.start_date).localeCompare(String(b.start_date));
            if (cmp !== 0) return cmp;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });

    const safeSeasons = (Array.isArray(seasons) ? seasons : [])
        .filter(s => s && typeof s === 'object' && s.start_date && s.end_date)
        .slice()
        .sort((a, b) => {
            const cmp = String(a.start_date).localeCompare(String(b.start_date));
            if (cmp !== 0) return cmp;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });

    const seasonBuckets = new Map();
    for (const s of safeSeasons) {
        const key = `season:${s.id || `${s.name}_${s.start_date}_${s.end_date}`}`;
        seasonBuckets.set(key, {
            key,
            type: 'season',
            seasonId: s.id || null,
            title: s.name || 'Temporada Base',
            start_date: s.start_date,
            end_date: s.end_date,
            isHistoricalSeason: Boolean(todayStr && s.end_date < todayStr),
            items: [],
            warningCount: 0
        });
    }

    const outOfSeasonItems = [];
    const historicalOutOfSeasonItems = [];

    for (const period of safePeriods) {
        const isHistoricalPeriod = Boolean(todayStr && period.end_date < todayStr);
        const overlappingSeasons = safeSeasons.filter(
            s => period.start_date <= s.end_date && period.end_date >= s.start_date
        );

        if (overlappingSeasons.length === 0) {
            const entry = {
                period,
                status: 'out_of_season',
                warning: 'Fuera de temporada',
                overlappingSeasonIds: []
            };
            if (isHistoricalPeriod) {
                historicalOutOfSeasonItems.push(entry);
            } else {
                outOfSeasonItems.push(entry);
            }
            continue;
        }

        // Asignar exactamente una vez a la primera temporada con la que solapa (ordenada por start_date)
        const primarySeason = overlappingSeasons[0];
        const primaryKey = `season:${primarySeason.id || `${primarySeason.name}_${primarySeason.start_date}_${primarySeason.end_date}`}`;
        const bucket = seasonBuckets.get(primaryKey);

        const fullyInsideSingle =
            overlappingSeasons.length === 1 &&
            period.start_date >= primarySeason.start_date &&
            period.end_date <= primarySeason.end_date;

        let status = 'inside_season';
        let warning = null;

        if (overlappingSeasons.length > 1) {
            status = 'crosses_seasons';
            const names = overlappingSeasons.map(s => s.name || 'Temporada').join(' → ');
            warning = `Cruza temporadas (${names})`;
        } else if (!fullyInsideSingle) {
            status = 'partial_out_of_season';
            warning = `Excede límites de ${primarySeason.name || 'la temporada'}`;
        }

        const item = {
            period,
            status,
            warning,
            overlappingSeasonIds: overlappingSeasons.map(s => s.id)
        };

        if (bucket) {
            bucket.items.push(item);
            if (warning) {
                bucket.warningCount += 1;
            }
        }
    }

    const activeSeasonGroups = [];
    const historicalGroups = [];

    for (const bucket of seasonBuckets.values()) {
        if (bucket.isHistoricalSeason) {
            if (bucket.items.length > 0) {
                historicalGroups.push(bucket);
            }
        } else {
            activeSeasonGroups.push(bucket);
        }
    }

    const outOfSeasonGroup = outOfSeasonItems.length > 0
        ? {
            key: 'out_of_season',
            type: 'out_of_season',
            seasonId: null,
            title: 'Periodos fuera de temporada',
            start_date: null,
            end_date: null,
            isHistoricalSeason: false,
            items: outOfSeasonItems,
            warningCount: outOfSeasonItems.length
        }
        : null;

    if (historicalOutOfSeasonItems.length > 0) {
        historicalGroups.push({
            key: 'out_of_season_historical',
            type: 'out_of_season',
            seasonId: null,
            title: 'Periodos históricos fuera de temporada',
            start_date: null,
            end_date: null,
            isHistoricalSeason: true,
            items: historicalOutOfSeasonItems,
            warningCount: historicalOutOfSeasonItems.length
        });
    }

    const historicalCount = historicalGroups.reduce((acc, g) => acc + g.items.length, 0);

    return {
        activeSeasonGroups,
        outOfSeasonGroup,
        historicalGroups,
        historicalCount
    };
}

export default Settings;
