import React, { useState, useEffect } from 'react';
import { Bell, Activity, Clock, CheckCircle2, XCircle, AlertCircle, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';

const ALARM_TYPES = {
  heating: 'Calefacción',
  fridge: 'Frigorífico',
  hot_water: 'Agua caliente',
  outdoor_light: 'Luz exterior'
};

const HOUSES = {
  gredos: 'La Libélula de Gredos',
  valles: 'La Libélula de Valles'
};

const STATUS_LABELS = {
  pending: 'Pendiente',
  sent: 'Enviado',
  failed: 'Fallido',
  obsolete: 'Obsoleto'
};

const Alarms = () => {
  const [settings, setSettings] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [isSaving, setIsSaving] = useState({});
  const [saveError, setSaveError] = useState({});
  const [saveSuccess, setSaveSuccess] = useState({});

  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  const [reconcileData, setReconcileData] = useState(null);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconcileError, setReconcileError] = useState(null);

  const [sendPreviewLoading, setSendPreviewLoading] = useState(false);
  const [sendPreviewError, setSendPreviewError] = useState(null);
  const [sendPreviewData, setSendPreviewData] = useState(null);

  const handleFetchSendPreview = async () => {
    if (!session?.access_token) return;
    
    setSendPreviewLoading(true);
    setSendPreviewError(null);
    try {
      const response = await fetch('/api/alarms/send-preview', {
        headers: { 'Authorization': 'Bearer ' + session.access_token }
      });
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'No se pudo cargar la simulación de envío');
      }
      setSendPreviewData(data);
    } catch (err) {
      setSendPreviewError(err.message);
    } finally {
      setSendPreviewLoading(false);
    }
  };


  
  const [applyLoading, setApplyLoading] = useState(false);
  const [applySuccessMessage, setApplySuccessMessage] = useState('');

  const [telegramLoading, setTelegramLoading] = useState(false);
  const [telegramSuccess, setTelegramSuccess] = useState('');
  const [telegramError, setTelegramError] = useState('');

  const handleTestTelegram = async () => {
    if (!session?.access_token || telegramLoading) return;
    
    setTelegramLoading(true);
    setTelegramSuccess('');
    setTelegramError('');
    
    try {
      const response = await fetch('/api/alarms/telegram-test', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + session.access_token }
      });
      
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'No se pudo enviar el mensaje de prueba');
      }
      
      setTelegramSuccess('Mensaje de prueba enviado correctamente.');
    } catch (err) {
      setTelegramError(err.message);
    } finally {
      setTelegramLoading(false);
    }
  };


  const handleApplyReconcile = async () => {
    if (!session?.access_token) return;
    
    const confirmMessage = "Esta acción actualizará el registro interno de alarmas.\nNo enviará ningún aviso por Telegram.\n¿Quieres continuar?";
    if (!window.confirm(confirmMessage)) {
      return;
    }

    setApplyLoading(true);
    setReconcileError(null);
    setApplySuccessMessage('');

    try {
      const response = await fetch('/api/alarms/reconcile', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + session.access_token }
      });
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'No se pudo aplicar la reconciliación');
      }
      
      const reactivatedPart = data.summary.reactivated_requested ? ` | Reactivados: ${data.summary.reactivated_requested}` : '';
      const msg = `Reconciliación aplicada correctamente. Creados solicitados: ${data.summary.created_requested} | Obsoletos solicitados: ${data.summary.obsoleted_requested}${reactivatedPart} | Sin cambios: ${data.summary.unchanged} | Pasados no creados: ${data.summary.skipped_past}`;
      setApplySuccessMessage(msg);

      // Refresh data
      await handleFetchReconcile();
      const logsResp = await fetch('/api/alarms/log', { headers: { 'Authorization': 'Bearer ' + session.access_token } });
      if (logsResp.ok) {
        const logsData = await logsResp.json();
        if (logsData.ok && logsData.logs) {
          setLogs(logsData.logs);
        }
      }
    } catch (err) {
      setReconcileError(err.message);
    } finally {
      setApplyLoading(false);
    }
  };



  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorSettings, setErrorSettings] = useState(null);
  const [errorLogs, setErrorLogs] = useState(null);

  const { session, signOut, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await signOut();
  };

  useEffect(() => {
    if (authLoading) return;
    if (!session) return;

    const fetchData = async () => {
      setLoading(true);
      try {
        const fetchOptions = {
          headers: {
            'Authorization': 'Bearer ' + session.access_token
          }
        };
        const [settingsRes, logsRes] = await Promise.all([
          fetch('/api/alarms/settings', fetchOptions).catch(() => null),
          fetch('/api/alarms/log', fetchOptions).catch(() => null)
        ]);

        if (settingsRes && settingsRes.ok) {
          const sData = await settingsRes.json();
          if (sData.ok) {
            setSettings(sData.settings);
            const initialDrafts = {};
            sData.settings.forEach(st => {
              initialDrafts[st.id] = {
                is_enabled: st.is_enabled,
                days_before: st.days_before,
                alarm_time: st.alarm_time ? st.alarm_time.slice(0, 5) : ''
              };
            });
            setDrafts(initialDrafts);
          }
          else setErrorSettings('No se pudo cargar la configuración de alarmas.');
        } else {
          setErrorSettings('No se pudo cargar la configuración de alarmas.');
        }

        if (logsRes && logsRes.ok) {
          const lData = await logsRes.json();
          if (lData.ok) setLogs(lData.logs);
          else setErrorLogs('No se pudo cargar el histórico de avisos.');
        } else {
          setErrorLogs('No se pudo cargar el histórico de avisos.');
        }
      } catch (err) {
        setErrorSettings('No se pudo cargar la configuración de alarmas.');
        setErrorLogs('No se pudo cargar el histórico de avisos.');
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [session, authLoading]);

  const formatDays = (days) => {
    if (days === 0) return 'Mismo día';
    if (days === 1) return '1 día antes';
    return `${days} días antes`;
  };

  const formatDateTime = (isoString) => {
    if (!isoString) return '-';
    try {
      const date = new Date(isoString);
      return new Intl.DateTimeFormat('es-ES', {
        timeZone: 'Europe/Madrid',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(date);
    } catch {
      return isoString;
    }
  };

  const renderStatusIcon = (status) => {
    switch(status) {
      case 'pending': return <Clock size={16} color="var(--color-primary)" />;
      case 'sent': return <CheckCircle2 size={16} color="green" />;
      case 'failed': return <XCircle size={16} color="red" />;
      case 'obsolete': return <AlertCircle size={16} color="gray" />;
      default: return null;
    }
  };

  const handleDraftChange = (id, field, value) => {
    setDrafts(prev => ({
      ...prev,
      [id]: {
        ...prev[id],
        [field]: value
      }
    }));
    setSaveError(prev => ({ ...prev, [id]: null }));
    setSaveSuccess(prev => ({ ...prev, [id]: false }));
  };


  const DIAGNOSTIC_REASONS = {
    invalid_check_in: 'Fecha de entrada no válida',
    invalid_alarm_time: 'Hora no válida',
    invalid_days_before: 'Antelación no válida',
    unsupported_house: 'Casa no reconocida',
    ambiguous_local_time: 'Hora local ambigua por cambio horario',
    nonexistent_local_time: 'Hora local inexistente por cambio horario'
  };

  
  const RECONCILE_REASONS = {
    schedule_changed: 'Horario modificado',
    setting_disabled: 'Tarea desactivada',
    booking_deleted: 'Reserva eliminada',
    house_mismatch: 'Casa no coincidente',
    already_sent_functional_task: 'Tarea ya enviada'
  };

  const handleFetchReconcile = async () => {
    if (!session?.access_token) return;
    setReconcileLoading(true);
    setReconcileError(null);
    try {
      const response = await fetch('/api/alarms/reconcile-preview', {
        headers: { 'Authorization': 'Bearer ' + session.access_token }
      });
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'No se pudo cargar la simulación de reconciliación');
      }
      setReconcileData(data);
    } catch (err) {
      setReconcileError(err.message);
    } finally {
      setReconcileLoading(false);
    }
  };

const handleFetchPreview = async () => {
    if (!session?.access_token) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const response = await fetch('/api/alarms/preview', {
        headers: { 'Authorization': 'Bearer ' + session.access_token }
      });
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || 'No se pudo cargar la previsualización');
      }
      setPreviewData(data);
    } catch (err) {
      setPreviewError(err.message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSave = async (id) => {
    const draft = drafts[id];
    const setting = settings.find(s => s.id === id);
    if (!draft || !setting) return;
    
    setIsSaving(prev => ({ ...prev, [id]: true }));
    setSaveError(prev => ({ ...prev, [id]: null }));
    setSaveSuccess(prev => ({ ...prev, [id]: false }));

    try {
      const response = await fetch('/api/alarms/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + session.access_token
        },
        body: JSON.stringify({
          id: id,
          house_id: setting.house_id,
          alarm_type: setting.alarm_type,
          is_enabled: draft.is_enabled,
          days_before: parseInt(draft.days_before, 10),
          alarm_time: draft.alarm_time
        })
      });

      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'No se pudo guardar la configuración');
      }

      setSettings(prev => prev.map(st => st.id === id ? result.setting : st));
      
      setDrafts(prev => ({
        ...prev,
        [id]: {
          is_enabled: result.setting.is_enabled,
          days_before: result.setting.days_before,
          alarm_time: result.setting.alarm_time.slice(0, 5)
        }
      }));
      setSaveSuccess(prev => ({ ...prev, [id]: true }));
      setTimeout(() => setSaveSuccess(prev => ({ ...prev, [id]: false })), 3000);
      
    } catch (err) {
      console.error(err);
      setSaveError(prev => ({ ...prev, [id]: err.message }));
    } finally {
      setIsSaving(prev => ({ ...prev, [id]: false }));
    }
  };

  const hasDraftChanged = (id) => {
    const originalSetting = settings.find(st => st.id === id);
    const draft = drafts[id];
    if (!originalSetting || !draft) return false;
    return originalSetting.is_enabled !== draft.is_enabled ||
           originalSetting.days_before !== parseInt(draft.days_before, 10) ||
           originalSetting.alarm_time.slice(0, 5) !== draft.alarm_time;
  };

  const getHouseSettings = (houseId) => settings.filter(s => s.house_id === houseId);

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', paddingBottom: '2rem' }}>
            <style>{`@media (max-width: 768px) {
          .alarms-desktop-only { display: none !important; }
          .alarms-mobile-only { display: inline-flex !important; justify-content: center; width: 100%; }
          .alarms-config-padding { padding: 1rem 0.5rem !important; }
          .alarms-config-grid { 
            grid-template-columns: 1.8fr 50px 2.2fr 1fr !important; 
            gap: 0.5rem !important; 
            font-size: 0.85rem !important; 
          }
          .alarms-status-cell { justify-content: center !important; }
          .alarms-status-header { text-align: center !important; }
          .alarms-status-badge { padding: 4px 0 !important; width: 28px !important; text-align: center; }
        }
        @media (min-width: 769px) {
          .alarms-mobile-only { display: none !important; }
          .alarms-config-grid { grid-template-columns: 1fr 1fr 1fr 1fr !important; }
        }`}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ backgroundColor: 'var(--color-primary)', padding: '0.75rem', borderRadius: '12px', display: 'flex', color: 'white' }}>
            <Bell size={24} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.8rem', fontWeight: '800', color: 'var(--color-text)', margin: 0 }}>Alarmas</h1>
            <p className="alarms-desktop-only" style={{ color: 'var(--color-text-muted)', margin: '0.25rem 0 0 0', fontSize: '0.95rem' }}>Configuración y estado de los avisos</p>
          </div>
        </div>

      </div>

      {loading ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
          <Activity className="animate-spin" style={{ margin: '0 auto 1rem', display: 'block' }} />
          Cargando alarmas...
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
          
          {errorSettings && (
            <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px' }}>
              {errorSettings}
            </div>
          )}

          <div style={{ padding: '0.85rem 1.25rem', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', color: '#166534', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
            <CheckCircle2 size={20} style={{ flexShrink: 0, color: '#16a34a' }} />
            <span>
              <strong>Gestión de Alarmas activa:</strong> Configuración individual de activación, días de antelación y hora de aviso para Gredos y Valles. Los cambios guardados se aplican directamente al motor de avisos automáticos.
            </span>
          </div>

          {!errorSettings && ['gredos', 'valles'].map(houseId => (
            <div key={houseId} style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid var(--color-border)', overflow: 'hidden' }}>
              <div style={{ backgroundColor: '#f8fafc', padding: '1rem 1.5rem', borderBottom: '1px solid var(--color-border)' }}>
                <h2 style={{ margin: 0, fontSize: '1.2rem', color: 'var(--color-text)' }}>{HOUSES[houseId]}</h2>
              </div>
              <div className="alarms-config-padding" style={{ padding: '1.5rem' }}>
                <div className="alarms-config-grid" style={{ display: 'grid', gap: '1rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '1rem', paddingBottom: '0.5rem', borderBottom: '1px solid #f1f5f9' }}>
                  <div>Tarea</div>
                  <div className="alarms-status-header">Activa</div>
                  <div>Antelación</div>
                  <div>Hora</div>
                  <div className="alarms-desktop-only" style={{ textAlign: 'right' }}>Acción</div>
                </div>
                {getHouseSettings(houseId).map(setting => {
                  const draft = drafts[setting.id];
                  if (!draft) return null;
                  const changed = hasDraftChanged(setting.id);
                  const saving = isSaving[setting.id];
                  const sError = saveError[setting.id];
                  const sSuccess = saveSuccess[setting.id];

                  return (
                  <div key={setting.id} style={{ marginBottom: '1.5rem' }}>
                    <div className="alarms-config-grid" style={{ display: 'grid', gap: '1rem' }}>
                      <div style={{ fontWeight: 500 }}>{ALARM_TYPES[setting.alarm_type] || setting.alarm_type}</div>
                      
                      <div className="alarms-status-cell" style={{ display: 'flex', alignItems: 'center' }}>
                        <input 
                          type="checkbox" 
                          checked={draft.is_enabled} 
                          onChange={(e) => handleDraftChange(setting.id, 'is_enabled', e.target.checked)}
                          disabled={saving} 
                          style={{ width: '1.2rem', height: '1.2rem', cursor: saving ? 'not-allowed' : 'pointer' }}
                        />
                      </div>
                      
                      <div>
                        <select 
                          value={draft.days_before} 
                          onChange={(e) => handleDraftChange(setting.id, 'days_before', e.target.value)}
                          disabled={saving} 
                          style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--color-border)', width: '100%', maxWidth: '120px', cursor: saving ? 'not-allowed' : 'pointer' }}
                        >
                          {[0, 1, 2, 3, 4, 5, 6, 7].map(d => (
                            <option key={d} value={d}>{d === 0 ? 'Mismo día' : d + (d > 1 ? ' días antes' : ' día antes')}</option>
                          ))}
                        </select>
                      </div>
                      
                      <div>
                        <input 
                          type="time" 
                          value={draft.alarm_time}
                          onChange={(e) => handleDraftChange(setting.id, 'alarm_time', e.target.value)}
                          disabled={saving} 
                          style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--color-border)', width: '100%', maxWidth: '120px', cursor: saving ? 'not-allowed' : 'pointer' }}
                        />
                      </div>
                      
                      <div className="alarms-action-col">
                        <button
                          type="button"
                          onClick={() => handleSave(setting.id)}
                          disabled={!changed || saving}
                          title={changed ? "Guardar cambios en esta regla de alarma" : "No hay cambios pendientes"}
                          style={{
                            padding: '0.5rem 1rem',
                            backgroundColor: saving ? '#93c5fd' : (sSuccess ? '#16a34a' : (changed ? 'var(--color-primary, #0284c7)' : '#f1f5f9')),
                            color: (saving || sSuccess || changed) ? 'white' : '#94a3b8',
                            border: 'none',
                            borderRadius: '8px',
                            fontWeight: '600',
                            cursor: (changed && !saving) ? 'pointer' : 'not-allowed',
                            transition: 'all 0.2s',
                            width: 'fit-content',
                            opacity: ((changed && !saving) || sSuccess) ? 1 : 0.8
                          }}
                        >
                          {saving ? 'Guardando...' : (sSuccess ? '¡Guardado!' : 'Guardar')}
                        </button>
                      </div>
                    </div>
                    {sError && (
                      <div style={{ color: '#991b1b', fontSize: '0.85rem', marginTop: '0.5rem' }}>
                        Error: {sError}
                      </div>
                    )}
                    {sSuccess && (
                      <div style={{ color: '#166534', fontSize: '0.85rem', marginTop: '0.5rem', fontWeight: 500 }}>
                        Configuración guardada correctamente.
                      </div>
                    )}
                  </div>
                )})}
                {getHouseSettings(houseId).length === 0 && (
                  <div style={{ color: 'var(--color-text-muted)' }}>No hay configuración disponible.</div>
                )}
              </div>
            </div>
          ))}

          
          
          {/* Sección Telegram */}
          <div style={{ backgroundColor: 'white', borderRadius: '12px', padding: '2rem', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)', marginBottom: '2rem' }}>
            <h2 style={{ fontSize: '1.25rem', fontWeight: '600', color: '#1e293b', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Bell size={20} color="#0d9488" />
              Telegram
            </h2>
            
            <p style={{ color: '#475569', marginBottom: '1.5rem', lineHeight: '1.5' }}>
              Comprueba que La Libélula puede enviar avisos al grupo privado de Telegram.
            </p>

            {telegramSuccess && (
              <div style={{ padding: '1rem', backgroundColor: '#dcfce7', color: '#166534', borderRadius: '8px', marginBottom: '1rem', fontWeight: '500' }}>
                {telegramSuccess}
              </div>
            )}
            
            {telegramError && (
              <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px', marginBottom: '1rem', fontWeight: '500' }}>
                Error: {telegramError}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', alignItems: 'flex-start' }}>
              <button 
                type="button"
                disabled={true}
                title="Los envíos reales de Telegram están deshabilitados por seguridad en esta versión."
                style={{
                  padding: '0.75rem 1.5rem',
                  backgroundColor: '#94a3b8',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontWeight: '600',
                  cursor: 'not-allowed',
                  opacity: 0.65
                }}
              >
                Enviar Telegram de prueba (Deshabilitado)
              </button>
              <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                ℹ️ Los envíos reales a Telegram están pausados en esta release por motivos de seguridad.
              </span>
            </div>
          </div>

          <div style={{ marginBottom: '2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', marginTop: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 style={{ fontSize: '1.4rem', fontWeight: '800', color: 'var(--color-text)' }}>Próximos avisos</h2>
              <button 
                onClick={handleFetchPreview}
                disabled={previewLoading}
                style={{
                  padding: '0.5rem 1rem',
                  backgroundColor: 'var(--color-primary)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontWeight: '600',
                  cursor: previewLoading ? 'not-allowed' : 'pointer',
                  opacity: previewLoading ? 0.7 : 1
                }}
              >
                {previewLoading ? 'Calculando...' : (previewData ? 'Actualizar previsualización' : 'Previsualizar próximos avisos')}
              </button>
            </div>
            
            {previewError && (
              <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px', marginBottom: '1rem' }}>
                Error: {previewError}
              </div>
            )}
            
            {previewData && (
              <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid var(--color-border)', padding: '1.5rem' }}>
                <div style={{ display: 'flex', gap: '2rem', marginBottom: '1.5rem', color: 'var(--color-text-muted)' }}>
                  <div>Reservas analizadas: <strong style={{ color: 'var(--color-text)' }}>{previewData.booking_count}</strong></div>
                  <div>Avisos calculados: <strong style={{ color: 'var(--color-text)' }}>{previewData.alarm_count}</strong></div>
                </div>

                {previewData.diagnostics && previewData.diagnostics.length > 0 && (
                  <div style={{ marginBottom: '1.5rem', border: '1px solid #fecaca', borderRadius: '8px', overflow: 'hidden' }}>
                    <div style={{ backgroundColor: '#fee2e2', padding: '0.75rem 1rem', color: '#991b1b', fontWeight: '600' }}>Diagnósticos</div>
                    <div style={{ backgroundColor: 'white', padding: '1rem' }}>
                      {previewData.diagnostics.map((diag, idx) => (
                        <div key={idx} style={{ marginBottom: '0.5rem', color: '#7f1d1d', fontSize: '0.9rem' }}>
                          <span style={{ fontWeight: '600' }}>{HOUSES[diag.house_id] || diag.house_id}</span> - {ALARM_TYPES[diag.alarm_type] || diag.alarm_type}: {DIAGNOSTIC_REASONS[diag.reason] || diag.reason}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                
                {previewData.alarms && previewData.alarms.length > 0 ? (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '700px' }}>
                      <thead style={{ backgroundColor: '#f8fafc', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                        <tr>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Casa</th>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Tarea</th>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Entrada</th>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Antelación</th>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Hora</th>
                          <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Fecha/hora prevista local</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewData.alarms.map((alarm, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[alarm.house_id] || alarm.house_id}</td>
                            <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[alarm.alarm_type] || alarm.alarm_type}</td>
                            <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.check_in}</td>
                            <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.days_before === 0 ? 'Mismo día' : alarm.days_before + (alarm.days_before > 1 ? ' días antes' : ' día antes')}</td>
                            <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.alarm_time}</td>
                            <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-primary)' }}>{alarm.scheduled_local.replace('T', ' ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '1rem' }}>No hay avisos próximos calculados.</div>
                )}
              </div>
            )}
          </div>

          
          
          {/* Sección Simulación de envío */}
          <div style={{ backgroundColor: 'white', borderRadius: '12px', padding: '2rem', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)', marginBottom: '2rem', border: '2px dashed #93c5fd' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 style={{ fontSize: '1.4rem', fontWeight: '800', color: '#1e3a8a' }}>Simulación de envío (Dry-run)</h2>
              <button 
                onClick={handleFetchSendPreview}
                disabled={sendPreviewLoading}
                style={{
                  padding: '0.75rem 1.5rem',
                  backgroundColor: '#2563eb',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontWeight: '600',
                  cursor: sendPreviewLoading ? 'not-allowed' : 'pointer',
                  opacity: sendPreviewLoading ? 0.7 : 1
                }}
              >
                {sendPreviewLoading ? 'Calculando...' : 'Ver qué se enviaría ahora'}
              </button>
            </div>
            
            <p style={{ color: '#475569', marginBottom: '1.5rem', lineHeight: '1.5' }}>
              <strong>SIMULACIÓN — No se ha enviado ningún Telegram.</strong><br/>
              Comprueba qué alarmas están vencidas y qué mensajes se generarían exactamente si el emisor se ejecutara en este instante.
            </p>

            {sendPreviewError && (
              <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px', marginBottom: '1rem' }}>
                Error: {sendPreviewError}
              </div>
            )}

            {sendPreviewData && sendPreviewData.summary && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '1rem', marginBottom: '2rem' }}>
                  <div style={{ backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '800', color: '#334155' }}>{sendPreviewData.summary.active_logs}</div>
                    <div style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: '600', textTransform: 'uppercase' }}>Logs analizados</div>
                  </div>
                  <div style={{ backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '800', color: '#3b82f6' }}>{sendPreviewData.summary.future}</div>
                    <div style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: '600', textTransform: 'uppercase' }}>Futuros</div>
                  </div>
                  <div style={{ backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '800', color: '#16a34a' }}>{sendPreviewData.summary.due}</div>
                    <div style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: '600', textTransform: 'uppercase' }}>A Enviar (Due)</div>
                  </div>
                  <div style={{ backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '800', color: '#ea580c' }}>{sendPreviewData.summary.retry_wait}</div>
                    <div style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: '600', textTransform: 'uppercase' }}>En espera (Retry)</div>
                  </div>
                  <div style={{ backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '800', color: '#b91c1c' }}>{sendPreviewData.summary.obsolete + sendPreviewData.summary.stale + sendPreviewData.summary.invalid + sendPreviewData.summary.retry_exhausted}</div>
                    <div style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: '600', textTransform: 'uppercase' }}>Descartados</div>
                  </div>
                </div>
                
                {sendPreviewData.groups_to_send && sendPreviewData.groups_to_send.length > 0 ? (
                  <div>
                    <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '1rem', color: '#1e293b' }}>
                      Mensajes Telegram Resultantes ({sendPreviewData.summary.groups_to_send})
                    </h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      {sendPreviewData.groups_to_send.map((g, idx) => (
                        <div key={idx} style={{ backgroundColor: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '8px', padding: '1.5rem', whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: '0.9rem', color: '#0369a1' }}>
                          {g.message}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: '2rem', textAlign: 'center', backgroundColor: '#f8fafc', borderRadius: '8px', color: '#64748b', fontWeight: '500' }}>
                    No hay ningún aviso vencido para enviar en este momento.
                  </div>
                )}
              </>
            )}
          </div>

          <div style={{ marginBottom: '2rem' }}>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', marginTop: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 style={{ fontSize: '1.4rem', fontWeight: '800', color: 'var(--color-text)' }}>Simulación de reconciliación</h2>
              
              <div style={{ display: 'flex', gap: '1rem' }}>
                <button 
                  onClick={handleFetchReconcile}
                  disabled={reconcileLoading || applyLoading}
                  style={{
                    padding: '0.5rem 1rem',
                    backgroundColor: 'var(--color-secondary, #64748b)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: '600',
                    cursor: (reconcileLoading || applyLoading) ? 'not-allowed' : 'pointer',
                    opacity: (reconcileLoading || applyLoading) ? 0.7 : 1
                  }}
                >
                  {reconcileLoading ? 'Calculando...' : 'Simular reconciliación'}
                </button>

                {reconcileData && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <button 
                      type="button"
                      onClick={handleApplyReconcile}
                      disabled={applyLoading || reconcileLoading}
                      title="Sincronizar y aplicar en firme los avisos pendientes en la base de datos."
                      style={{
                        padding: '0.5rem 1rem',
                        backgroundColor: (applyLoading || reconcileLoading) ? '#94a3b8' : '#059669',
                        color: 'white',
                        border: 'none',
                        borderRadius: '8px',
                        fontWeight: '600',
                        cursor: (applyLoading || reconcileLoading) ? 'not-allowed' : 'pointer',
                        opacity: (applyLoading || reconcileLoading) ? 0.7 : 1
                      }}
                    >
                      {applyLoading ? 'Aplicando...' : 'Aplicar reconciliación'}
                    </button>
                    <span style={{ fontSize: '0.75rem', color: '#059669' }}>
                      Sincronización en base de datos habilitada y protegida.
                    </span>
                  </div>
                )}
              </div>

            </div>
            
            
            {applySuccessMessage && (
              <div style={{ padding: '1rem', backgroundColor: '#dcfce7', color: '#166534', borderRadius: '8px', marginBottom: '1rem', fontWeight: '500' }}>
                {applySuccessMessage}
              </div>
            )}
            
            {reconcileError && (

              <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px', marginBottom: '1rem' }}>
                Error: {reconcileError}
              </div>
            )}

            {reconcileData && (
              <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid var(--color-border)', padding: '1.5rem' }}>
                
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2rem', marginBottom: '1.5rem', color: 'var(--color-text-muted)' }}>
                  <div>Reservas analizadas: <strong style={{ color: 'var(--color-text)' }}>{reconcileData.summary.bookings_analyzed}</strong></div>
                  <div>Configuraciones analizadas: <strong style={{ color: 'var(--color-text)' }}>{reconcileData.summary.settings_analyzed}</strong></div>
                  <div>Logs analizados: <strong style={{ color: 'var(--color-text)' }}>{reconcileData.summary.logs_analyzed}</strong></div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2rem', marginBottom: '2rem', color: 'var(--color-text-muted)', backgroundColor: '#f8fafc', padding: '1rem', borderRadius: '8px' }}>
                  <div>A crear: <strong style={{ color: '#059669' }}>{reconcileData.summary.to_create}</strong></div>
                  <div>A marcar obsoletos: <strong style={{ color: '#d97706' }}>{reconcileData.summary.to_obsolete}</strong></div>
                  <div>Sin cambios: <strong style={{ color: 'var(--color-text)' }}>{reconcileData.summary.unchanged}</strong></div>
                  <div>Pasados no creados: <strong style={{ color: '#64748b' }}>{reconcileData.summary.skipped_past}</strong></div>
                  <div>Conflictos: <strong style={{ color: '#dc2626' }}>{reconcileData.summary.conflicts}</strong></div>
                </div>

                {reconcileData.diagnostics && reconcileData.diagnostics.length > 0 && (
                  <div style={{ marginBottom: '1.5rem', border: '1px solid #fecaca', borderRadius: '8px', overflow: 'hidden' }}>
                    <div style={{ backgroundColor: '#fee2e2', padding: '0.75rem 1rem', color: '#991b1b', fontWeight: '600' }}>Diagnósticos</div>
                    <div style={{ backgroundColor: 'white', padding: '1rem' }}>
                      {reconcileData.diagnostics.map((diag, idx) => (
                        <div key={idx} style={{ marginBottom: '0.5rem', color: '#7f1d1d', fontSize: '0.9rem' }}>
                          <span style={{ fontWeight: '600' }}>{HOUSES[diag.house_id] || diag.house_id}</span> - {ALARM_TYPES[diag.alarm_type] || diag.alarm_type}: {DIAGNOSTIC_REASONS[diag.reason] || diag.reason}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {reconcileData.conflicts && reconcileData.conflicts.length > 0 && (
                  <div style={{ marginBottom: '2rem' }}>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '0.5rem', color: '#991b1b' }}>Conflictos detectados</h3>
                    <div style={{ backgroundColor: 'white', border: '1px solid #fecaca', borderRadius: '8px', overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '700px' }}>
                        <thead style={{ backgroundColor: '#fee2e2', color: '#991b1b', fontSize: '0.85rem' }}>
                          <tr>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fecaca' }}>Casa</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fecaca' }}>Tarea</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fecaca' }}>Fecha/hora programada</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fecaca' }}>Motivo</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reconcileData.conflicts.map((c, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid #fee2e2' }}>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[c.house_id] || c.house_id}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[c.alarm_type] || c.alarm_type}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{formatDateTime(c.scheduled_for)}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{c.reason === 'obsolete_exact_match' ? 'Existe un registro obsoleto exactamente para este aviso' : c.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {reconcileData.to_obsolete && reconcileData.to_obsolete.length > 0 && (
                  <div style={{ marginBottom: '2rem' }}>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '0.5rem', color: '#b45309' }}>Registros que quedarían obsoletos</h3>
                    <div style={{ backgroundColor: 'white', border: '1px solid #fde68a', borderRadius: '8px', overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '700px' }}>
                        <thead style={{ backgroundColor: '#fef3c7', color: '#92400e', fontSize: '0.85rem' }}>
                          <tr>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fde68a' }}>Casa</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fde68a' }}>Tarea</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fde68a' }}>Fecha/hora programada</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fde68a' }}>Estado actual</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #fde68a' }}>Motivo</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reconcileData.to_obsolete.map((obs, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid #fef3c7' }}>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[obs.house_id] || obs.house_id}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[obs.alarm_type] || obs.alarm_type}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{formatDateTime(obs.scheduled_for)}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{STATUS_LABELS[obs.status] || obs.status}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{RECONCILE_REASONS[obs.reason] || obs.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div style={{ marginBottom: '2rem' }}>
                  <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '0.5rem', color: '#047857' }}>Avisos que se crearían</h3>
                  {reconcileData.to_create && reconcileData.to_create.length > 0 ? (
                    <div style={{ backgroundColor: 'white', border: '1px solid #a7f3d0', borderRadius: '8px', overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '700px' }}>
                        <thead style={{ backgroundColor: '#ecfdf5', color: '#065f46', fontSize: '0.85rem' }}>
                          <tr>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Casa</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Tarea</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Entrada</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Antelación</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Hora</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #a7f3d0' }}>Fecha/hora prevista local</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reconcileData.to_create.map((alarm, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid #ecfdf5' }}>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[alarm.house_id] || alarm.house_id}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[alarm.alarm_type] || alarm.alarm_type}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.check_in}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.days_before === 0 ? 'Mismo día' : alarm.days_before + (alarm.days_before > 1 ? ' días antes' : ' día antes')}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.alarm_time}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 600 }}>{alarm.scheduled_local.replace('T', ' ')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '1rem', border: '1px dashed var(--color-border)', borderRadius: '8px' }}>Ninguno</div>
                  )}
                </div>

                <div style={{ marginBottom: '1rem' }}>
                  <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '0.5rem', color: '#475569' }}>Avisos pasados que no se crearían</h3>
                  <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginBottom: '1rem' }}>Estos avisos son anteriores al momento actual y no se crearían como pendientes.</p>
                  {reconcileData.skipped_past && reconcileData.skipped_past.length > 0 ? (
                    <div style={{ backgroundColor: 'white', border: '1px solid #e2e8f0', borderRadius: '8px', overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '700px' }}>
                        <thead style={{ backgroundColor: '#f1f5f9', color: '#334155', fontSize: '0.85rem' }}>
                          <tr>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Casa</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Tarea</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Entrada</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Antelación</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Hora</th>
                            <th style={{ padding: '1rem', borderBottom: '1px solid #e2e8f0' }}>Fecha/hora prevista local</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reconcileData.skipped_past.map((alarm, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[alarm.house_id] || alarm.house_id}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[alarm.alarm_type] || alarm.alarm_type}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.check_in}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.days_before === 0 ? 'Mismo día' : alarm.days_before + (alarm.days_before > 1 ? ' días antes' : ' día antes')}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{alarm.alarm_time}</td>
                              <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 600 }}>{alarm.scheduled_local.replace('T', ' ')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '1rem', border: '1px dashed var(--color-border)', borderRadius: '8px' }}>Ninguno</div>
                  )}
                </div>

              </div>
            )}
          </div>

          <div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: '800', color: 'var(--color-text)', marginBottom: '1rem', marginTop: '1rem' }}>Últimos avisos</h2>
            
            {errorLogs ? (
              <div style={{ padding: '1rem', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '8px' }}>
                {errorLogs}
              </div>
            ) : logs.length === 0 ? (
              <div style={{ padding: '2rem', backgroundColor: 'white', borderRadius: '12px', border: '1px solid var(--color-border)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                Todavía no hay avisos registrados.
              </div>
            ) : (
              <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid var(--color-border)', overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '800px' }}>
                  <thead style={{ backgroundColor: '#f8fafc', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                    <tr>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Creado</th>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Casa</th>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Tarea</th>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Programado para</th>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Estado</th>
                      <th style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>Intento / Enviado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map(log => (
                      <tr key={log.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{formatDateTime(log.created_at)}</td>
                        <td style={{ padding: '1rem', fontSize: '0.9rem', fontWeight: 500 }}>{HOUSES[log.house_id] || log.house_id}</td>
                        <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{ALARM_TYPES[log.alarm_type] || log.alarm_type}</td>
                        <td style={{ padding: '1rem', fontSize: '0.9rem' }}>{formatDateTime(log.scheduled_for)}</td>
                        <td style={{ padding: '1rem' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', fontWeight: 600 }}>
                            {renderStatusIcon(log.status)}
                            {STATUS_LABELS[log.status] || log.status}
                          </div>
                        </td>
                        <td style={{ padding: '1rem', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                          {log.sent_at ? formatDateTime(log.sent_at) : (log.last_attempt_at ? `Intento: ${formatDateTime(log.last_attempt_at)}` : '-')}
                          {log.error_message && <div style={{ color: '#991b1b', marginTop: '4px', fontSize: '0.8rem' }}>Error: {log.error_message}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Alarms;

















