import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { ApiError, api, setAccessToken } from "../api/client.ts";
import { AuthContext } from "./context.ts";
import type { User } from "./context.ts";

export function AuthProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [signedOut, setSignedOut] = useState(false);

    useEffect(() => {
        let ignore = false;

        // the client refreshes on a 401 by itself, so one call restores the session
        async function load() {
            try {
                const me = await api.get<User>("/users/me");
                if (!ignore) setUser(me);
            } catch {
                if (!ignore) setAccessToken(undefined);
            } finally {
                if (!ignore) setIsLoading(false);
            }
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

        void load();
        window.addEventListener("pageshow", onPageShow);
        return () => {
            ignore = true;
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
        () => ({ user, isLoading, signedOut, login, logout }),
        [user, isLoading, signedOut, login, logout],
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
