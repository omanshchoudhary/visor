import { useEffect, useState } from "react";

const REFRESH_MS = 30_000;

type State<T> = {
    key: string;
    data?: T;
    error?: unknown;
};

// reloads every 30s while the tab is visible, and keeps the last data on a failed refresh
export function useRefreshing<T>(key: string, load: () => Promise<T>) {
    const [state, setState] = useState<State<T>>({ key });

    useEffect(() => {
        let ignore = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        async function run() {
            clearTimeout(timer);

            if (document.visibilityState === "visible") {
                try {
                    const data = await load();
                    if (!ignore) setState({ key, data });
                } catch (error: unknown) {
                    if (!ignore) {
                        setState((current) => ({
                            key,
                            data: current.key === key ? current.data : undefined,
                            error,
                        }));
                    }
                }
            }

            if (!ignore) timer = setTimeout(() => void run(), REFRESH_MS);
        }

        function onVisible() {
            if (document.visibilityState === "visible") void run();
        }

        void run();
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            ignore = true;
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
        // load changes identity each render, the key says when it really changed
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    const current = state.key === key ? state : undefined;

    return {
        data: current?.data,
        error: current?.error,
        loading: current?.data === undefined && current?.error === undefined,
    };
}
