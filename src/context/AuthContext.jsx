import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [session, setSession] = useState(null);
    const [loading, setLoading] = useState(true);
    const [authorizedAdminToken, setAuthorizedAdminToken] = useState(null);
    const adminAuthorized = Boolean(
        session?.access_token &&
        authorizedAdminToken === session.access_token
    );
    const sessionUserIdRef = useRef(null);

    useEffect(() => {
        let active = true;
        let authEventReceived = false;
        console.log("AuthContext: Starting effect");
        // Check active sessions and sets the user
        const setData = async () => {
            try {
                console.log("AuthContext: Fetching session...");
                const { data, error } = await supabase.auth.getSession();
                if (!active || authEventReceived) return;
                if (error) throw error;
                const session = data?.session;
                setAuthorizedAdminToken(null);
                sessionUserIdRef.current = session?.user?.id || null;
                setSession(session);
                setUser(session?.user || null);
                console.log("AuthContext: Session loaded", !!session);
            } catch (err) {
                if (active && !authEventReceived) {
                    console.error("AuthContext: Error in setData", err);
                }
            } finally {
                if (active && !authEventReceived) {
                    setLoading(false);
                }
            }
        };

        setData();

        // Listen for changes on auth state
        const { data } = supabase.auth.onAuthStateChange((_event, session) => {
            if (!active) return;
            authEventReceived = true;
            console.log("AuthContext: Auth state change event:", _event);
            const nextUserId = session?.user?.id || null;
            if (_event !== 'TOKEN_REFRESHED' || !nextUserId || sessionUserIdRef.current !== nextUserId) {
                setAuthorizedAdminToken(null);
            }
            sessionUserIdRef.current = nextUserId;
            setSession(session);
            setUser(session?.user || null);
            setLoading(false);
        });

        const subscription = data?.subscription;

        return () => {
            active = false;
            subscription?.unsubscribe();
        };
    }, []);

    const signUp = async (email, password) => {
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        return data;
    };

    const signIn = async (email, password) => {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        return data;
    };

    const signOut = async () => {
        const { error } = await supabase.auth.signOut();
        if (error) throw error;
    };

    const updatePassword = async (newPassword) => {
        const { data, error } = await supabase.auth.updateUser({
            password: newPassword
        });
        if (error) throw error;
        return data;
    };

    const resetPassword = async (email) => {
        const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        return data;
    };

    return (
        <AuthContext.Provider
            value={{
                user,
                session,
                loading,
                adminAuthorized,
                authorizedAdminToken,
                setAuthorizedAdminToken,
                signUp,
                signIn,
                signOut,
                updatePassword,
                resetPassword
            }}
        >
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
