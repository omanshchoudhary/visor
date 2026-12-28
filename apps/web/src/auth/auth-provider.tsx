import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { ApiError, api, onSessionEnded, setAccessToken } from "../api/client.ts";
import { AuthContext } from "./context.ts";
import type { User } from "./context.ts";

const RETRY_MS = 5000;

export function AuthProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [unreachable, setUnreachable] = useState(false);
    const [signedOut, setSignedOut] = useState(false);

    useEffect(() => {
        let ignore = false;
        let retry: ReturnType<typeof setTimeout> | undefined;

        // the client refreshes on a 401 by itself, so one call restores the session
        async function load() {
            clearTimeout(retry);

            try {
                const me = await api.get<User>("/users/me");
                if (ignore) return;
                setUser(me);
                setSignedOut(false);
            } catch (caught) {
                if (ignore) return;
                // only a 401 means signed out
                if (!(caught instanceof ApiError && caught.status === 401)) {
                    setUnreachable(true);
                    retry = setTimeout(() => void load(), RETRY_MS);
                    return;
                }
                setAccessToken(undefined);
            }

            setUnreachable(false);
            setIsLoading(false);
        }

        // the back button can bring this page back from before a sign-out
        function onPageShow(event: PageTransitionEvent) {
            if (!event.persisted) return;
            setAccessToken(undefined);
            setUser(null);
            setSignedOut(true);
            setIsLoading(true);
            void load();
        }

        const stopListening = onSessionEnded(() => setUser(null));
        void load();
        window.addEventListener("pageshow", onPageShow);
        return () => {
            ignore = true;
            clearTimeout(retry);
            stopListening();
            window.removeEventListener("pageshow", onPageShow);
        };
    }, []);

    const login = useCallback(async (email: string, password: string) => {
        const body = await api.post<{ user: User; accessToken: string }>("/auth/login", {
            email,
            password,
        });
        setAccessToken(body.accessToken);
        setUser(body.user);
        setIsLoading(false);
        setSignedOut(false);
    }, []);

    const logout = useCallback(async () => {
        try {
            await api.post("/auth/logout");
        } catch (caught) {
            if (!(caught instanceof ApiError && caught.status === 401)) throw caught;
        }

        setAccessToken(undefined);
        setUser(null);
        setSignedOut(true);
    }, []);

    const value = useMemo(
        () => ({ user, isLoading, unreachable, signedOut, login, logout }),
        [user, isLoading, unreachable, signedOut, login, logout],
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
