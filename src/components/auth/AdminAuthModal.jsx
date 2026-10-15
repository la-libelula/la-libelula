import React, { useState } from 'react';
import { Lock, X, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const AdminAuthModal = ({ isOpen, onClose, onAuthenticated }) => {
    const { signIn } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(false);

    if (!isOpen) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (loading) return;

        const trimmedEmail = email.trim();
        if (!trimmedEmail || !password) {
            setError('Correo o contraseña incorrectos.');
            return;
        }

        setLoading(true);
        setError(null);

        try {
            const data = await signIn(trimmedEmail, password);
            setPassword('');
            setError(null);
            if (typeof onAuthenticated === 'function') {
                onAuthenticated(data?.session || null);
            }
        } catch {
            setError('Correo o contraseña incorrectos.');
        } finally {
            setLoading(false);
        }
    };

    const handleClose = () => {
        if (loading) return;
        setPassword('');
        setError(null);
        if (typeof onClose === 'function') {
            onClose();
        }
    };

    return (
        <div
            style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'rgba(0, 0, 0, 0.6)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 2000,
                backdropFilter: 'blur(4px)',
                padding: '1rem'
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-auth-title"
        >
            <div style={{
                backgroundColor: 'white',
                padding: '2.5rem 2rem',
                borderRadius: 'var(--radius-lg, 16px)',
                width: '100%',
                maxWidth: '400px',
                boxShadow: 'var(--shadow-lg, 0 10px 25px rgba(0,0,0,0.2))',
                position: 'relative'
            }}>
                <button
                    type="button"
                    onClick={handleClose}
                    disabled={loading}
                    aria-label="Cerrar modal"
                    style={{
                        position: 'absolute',
                        top: '16px',
                        right: '16px',
                        background: 'none',
                        border: 'none',
                        cursor: loading ? 'not-allowed' : 'pointer',
                        color: 'var(--color-text-muted, #64748b)',
                        padding: '4px'
                    }}
                >
                    <X size={20} />
                </button>

                <div style={{
                    backgroundColor: 'rgba(46, 90, 53, 0.1)',
                    width: '64px',
                    height: '64px',
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 1.5rem',
                    color: 'var(--color-primary, #2e5a35)'
                }}>
                    <Lock size={30} />
                </div>

                <h2
                    id="admin-auth-title"
                    style={{
                        fontSize: '1.4rem',
                        fontWeight: 800,
                        color: 'var(--color-primary, #2e5a35)',
                        marginBottom: '0.5rem',
                        textAlign: 'center'
                    }}
                >
                    Identificación de administrador
                </h2>
                <p style={{
                    color: 'var(--color-text-muted, #64748b)',
                    fontSize: '0.9rem',
                    marginBottom: '1.5rem',
                    textAlign: 'center',
                    lineHeight: 1.4
                }}>
                    Identifícate para modificar las tarifas y temporadas.
                </p>

                {error && (
                    <div style={{
                        padding: '0.75rem',
                        marginBottom: '1.25rem',
                        backgroundColor: '#fee2e2',
                        color: '#991b1b',
                        borderRadius: '8px',
                        fontSize: '0.85rem',
                        textAlign: 'center',
                        fontWeight: 600
                    }}>
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <div>
                        <label
                            htmlFor="admin-email"
                            style={{
                                display: 'block',
                                marginBottom: '0.4rem',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                color: 'var(--color-text, #1e293b)'
                            }}
                        >
                            Correo electrónico
                        </label>
                        <input
                            id="admin-email"
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            disabled={loading}
                            required
                            autoComplete="email"
                            placeholder="admin@ejemplo.com"
                            style={{
                                width: '100%',
                                padding: '0.75rem 1rem',
                                borderRadius: 'var(--radius-md, 8px)',
                                border: '1px solid var(--color-border, #cbd5e1)',
                                boxSizing: 'border-box',
                                fontSize: '0.95rem',
                                outline: 'none'
                            }}
                        />
                    </div>

                    <div>
                        <label
                            htmlFor="admin-password"
                            style={{
                                display: 'block',
                                marginBottom: '0.4rem',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                color: 'var(--color-text, #1e293b)'
                            }}
                        >
                            Contraseña
                        </label>
                        <input
                            id="admin-password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            disabled={loading}
                            required
                            autoComplete="current-password"
                            placeholder="••••••••"
                            style={{
                                width: '100%',
                                padding: '0.75rem 1rem',
                                borderRadius: 'var(--radius-md, 8px)',
                                border: '1px solid var(--color-border, #cbd5e1)',
                                boxSizing: 'border-box',
                                fontSize: '0.95rem',
                                outline: 'none'
                            }}
                        />
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                        <button
                            type="submit"
                            disabled={loading}
                            style={{
                                width: '100%',
                                padding: '0.85rem',
                                backgroundColor: 'var(--color-primary, #2e5a35)',
                                color: 'white',
                                border: 'none',
                                borderRadius: 'var(--radius-md, 8px)',
                                fontWeight: 700,
                                cursor: loading ? 'not-allowed' : 'pointer',
                                fontSize: '1rem',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.5rem',
                                opacity: loading ? 0.8 : 1
                            }}
                        >
                            {loading ? (
                                <>
                                    <Loader2 className="animate-spin" size={18} />
                                    <span>Identificando...</span>
                                </>
                            ) : (
                                'Identificarse'
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={handleClose}
                            disabled={loading}
                            style={{
                                width: '100%',
                                padding: '0.75rem',
                                backgroundColor: 'transparent',
                                color: 'var(--color-text-muted, #64748b)',
                                border: 'none',
                                fontWeight: 600,
                                cursor: loading ? 'not-allowed' : 'pointer',
                                fontSize: '0.9rem'
                            }}
                        >
                            Cancelar
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default AdminAuthModal;
