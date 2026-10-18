import React, { useState, useEffect, useRef } from 'react';
import { Eye, EyeOff, Pencil, Check, X, KeyRound } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const HOUSES_CONFIG = [
  { id: 'gredos', label: 'G', name: 'Gredos', badgeBg: 'var(--color-primary, #1e3a24)', badgeBorder: 'transparent', badgeColor: '#ffffff' },
  { id: 'valles', label: 'V', name: 'Valles', badgeBg: 'var(--color-secondary, #8b4513)', badgeBorder: 'transparent', badgeColor: '#ffffff' }
];

export default function KeyboxCodes() {
  const { session, loading: authLoading } = useAuth();
  const [codes, setCodes] = useState({ gredos: '', valles: '' });
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState({ gredos: false, valles: false });
  const [editingHouse, setEditingHouse] = useState(null);
  const [draftCode, setDraftCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState({ gredos: false, valles: false });
  const [error, setError] = useState(null);

  const inputRef = useRef(null);

  // Ocultar códigos automáticamente y limpiar estado al salir del Dashboard (desmontaje)
  useEffect(() => {
    return () => {
      setVisible({ gredos: false, valles: false });
      setEditingHouse(null);
      setDraftCode('');
    };
  }, []);

  // Cargar códigos iniciales de la API segura
  useEffect(() => {
    let isMounted = true;

    async function fetchCodes() {
      if (!session?.access_token) {
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        const res = await fetch('/api/auth/check?action=keybox', {
          headers: {
            'Authorization': 'Bearer ' + session.access_token
          }
        });
        if (!res.ok) {
          throw new Error('No se pudieron cargar los códigos');
        }
        const data = await res.json();
        if (isMounted && data?.ok && data?.codes) {
          setCodes({
            gredos: String(data.codes.gredos || ''),
            valles: String(data.codes.valles || '')
          });
        }
      } catch (err) {
        // No registrar datos sensibles
        if (isMounted) setError('No disponible');
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    if (!authLoading) {
      fetchCodes();
    }

    return () => {
      isMounted = false;
    };
  }, [session, authLoading]);

  // Enfocar automáticamente el input al entrar en modo edición
  useEffect(() => {
    if (editingHouse && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingHouse]);

  const toggleVisibility = (houseId) => {
    setVisible(prev => ({
      ...prev,
      [houseId]: !prev[houseId]
    }));
  };

  const startEditing = (houseId) => {
    setEditingHouse(houseId);
    setDraftCode(codes[houseId] || '');
    setError(null);
  };

  const cancelEditing = () => {
    setEditingHouse(null);
    setDraftCode('');
    setError(null);
  };

  const handleDraftChange = (e) => {
    // Filtrar estrictamente solo 0-9, * y #, con longitud máxima de 4
    const val = e.target.value.replace(/[^0-9*#]/g, '').slice(0, 4);
    setDraftCode(val);
    setError(null);
  };

  const handleSave = async (houseId) => {
    if (draftCode.length !== 4) {
      setError('Debe tener 4 caracteres (0-9, * o #)');
      return;
    }
    if (!session?.access_token) return;

    setSaving(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/check?action=keybox', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + session.access_token
        },
        body: JSON.stringify({
          house_id: houseId,
          code: draftCode
        })
      });

      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Error al guardar el código');
      }

      setCodes(prev => ({ ...prev, [houseId]: draftCode }));
      setEditingHouse(null);
      setDraftCode('');
      setSuccess(prev => ({ ...prev, [houseId]: true }));
      setTimeout(() => {
        setSuccess(prev => ({ ...prev, [houseId]: false }));
      }, 2500);

    } catch (err) {
      setError(err?.message || 'Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e, houseId) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave(houseId);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditing();
    }
  };

  // Si no hay sesión autenticada, no renderizar nada
  if (!session) return null;

  return (
    <div className="keybox-wrapper">
      <style>{`
        .keybox-wrapper {
          display: flex;
          align-items: center;
        }
        .keybox-container {
          display: flex;
          gap: 0.6rem;
        }
        /* PC: disposición horizontal a la derecha */
        @media (min-width: 641px) {
          .keybox-container {
            flex-direction: row;
            align-items: center;
          }
        }
        /* Móvil: disposición vertical (G arriba, V debajo) a la derecha */
        @media (max-width: 640px) {
          .keybox-wrapper {
            margin-left: auto;
          }
          .keybox-container {
            flex-direction: column;
            align-items: flex-end;
            gap: 0.4rem;
          }
          /* Ocultar totalmente el valor en móvil cuando el código está oculto, sin reservar espacio */
          .keybox-value.keybox-value-hidden {
            display: none;
          }
        }
        .keybox-card {
          display: inline-flex;
          align-items: center;
          background: var(--color-surface, #ffffff);
          border: 1px solid var(--color-border, #e5e7eb);
          border-radius: 8px;
          padding: 3px 6px;
          gap: 6px;
          box-shadow: 0 1px 2px rgba(0,0,0,0.04);
          min-height: 36px;
          box-sizing: border-box;
        }
        .keybox-badge {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          font-weight: 700;
          font-size: 0.75rem;
          user-select: none;
          flex-shrink: 0;
          line-height: 1;
        }
        .keybox-value {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
          font-size: 0.95rem;
          letter-spacing: 2px;
          font-weight: 600;
          color: var(--color-text, #111827);
          min-width: 44px;
          text-align: center;
          user-select: none;
        }
        .keybox-input {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
          font-size: 0.95rem;
          letter-spacing: 2px;
          font-weight: 600;
          width: 58px;
          text-align: center;
          padding: 2px 4px;
          border: 1px solid var(--color-primary, #1e3a24);
          border-radius: 4px;
          outline: none;
          background: #ffffff;
          box-sizing: border-box;
        }
        .keybox-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: none;
          color: var(--color-text-muted, #6b7280);
          cursor: pointer;
          padding: 4px;
          border-radius: 4px;
          min-width: 28px;
          min-height: 28px;
          transition: background 0.15s, color 0.15s;
        }
        .keybox-btn:hover:not(:disabled) {
          background: rgba(0, 0, 0, 0.05);
          color: var(--color-text, #111827);
        }
        .keybox-btn:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }
        .keybox-success-badge {
          font-size: 0.75rem;
          color: #166534;
          background: #dcfce7;
          border-radius: 4px;
          padding: 2px 6px;
          font-weight: 500;
          animation: fadeIn 0.2s ease-in-out;
        }
        .keybox-error-badge {
          font-size: 0.72rem;
          color: #991b1b;
          background: #fee2e2;
          border-radius: 4px;
          padding: 2px 4px;
          max-width: 140px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: scale(0.95); }
          to { opacity: 1; transform: scale(1); }
        }
      `}</style>

      <div className="keybox-container">
        {HOUSES_CONFIG.map(house => {
          const houseId = house.id;
          const isEditing = editingHouse === houseId;
          const isShown = visible[houseId];
          const rawCode = codes[houseId] || '';
          const hasSuccess = success[houseId];

          return (
            <div key={houseId} className="keybox-card" title={`Caja de seguridad de ${house.name}`}>
              {/* Badge G o V */}
              <span
                className="keybox-badge"
                style={{
                  backgroundColor: house.badgeBg,
                  color: house.badgeColor
                }}
              >
                {house.label}
              </span>

              {/* Si se acaba de guardar con éxito */}
              {hasSuccess ? (
                <span className="keybox-success-badge">¡Guardado!</span>
              ) : isEditing ? (
                /* Modo Edición */
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <input
                    ref={inputRef}
                    type="text"
                    className="keybox-input"
                    value={draftCode}
                    onChange={handleDraftChange}
                    onKeyDown={(e) => handleKeyDown(e, houseId)}
                    disabled={saving}
                    placeholder="••••"
                    maxLength={4}
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck="false"
                  />
                  <button
                    type="button"
                    className="keybox-btn"
                    onClick={() => handleSave(houseId)}
                    disabled={saving || draftCode.length !== 4}
                    title="Guardar código"
                    style={{ color: '#16a34a' }}
                  >
                    <Check size={16} />
                  </button>
                  <button
                    type="button"
                    className="keybox-btn"
                    onClick={cancelEditing}
                    disabled={saving}
                    title="Cancelar"
                    style={{ color: '#dc2626' }}
                  >
                    <X size={16} />
                  </button>
                </div>
              ) : (
                /* Modo Visualización Protegida */
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span className={`keybox-value ${!isShown ? 'keybox-value-hidden' : ''}`}>
                    {loading ? '••••' : (isShown ? (rawCode || '----') : '••••')}
                  </span>

                  {/* Icono Ojo Independiente */}
                  <button
                    type="button"
                    className="keybox-btn"
                    onClick={() => toggleVisibility(houseId)}
                    disabled={loading || !rawCode}
                    title={isShown ? 'Ocultar código' : 'Mostrar código'}
                    aria-label={isShown ? 'Ocultar código' : 'Mostrar código'}
                  >
                    {isShown ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>

                  {/* Icono Editar */}
                  <button
                    type="button"
                    className="keybox-btn"
                    onClick={() => startEditing(houseId)}
                    disabled={loading}
                    title="Modificar código"
                    aria-label="Modificar código"
                  >
                    <Pencil size={13} />
                  </button>
                </div>
              )}

              {/* Error si ocurre en esta casa */}
              {error && isEditing && (
                <span className="keybox-error-badge" title={error}>{error}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
