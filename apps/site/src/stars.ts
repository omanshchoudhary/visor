import { useEffect, useState } from "react";

const REPO_API = "https://api.github.com/repos/omanshchoudhary/visor";

export function formatStars(count: number): string {
    if (count < 1000) return String(count);

    return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
}

export function useStars(): number | undefined {
    const [stars, setStars] = useState<number | undefined>(undefined);

    useEffect(() => {
        const controller = new AbortController();

        fetch(REPO_API, { signal: controller.signal })
            .then((response) => (response.ok ? response.json() : undefined))
            .then((body: unknown) => {
                const count = (body as { stargazers_count?: unknown } | undefined)
                    ?.stargazers_count;
                if (typeof count === "number" && count > 0) setStars(count);
            })
            .catch(() => undefined);

        return () => controller.abort();
    }, []);

    return stars;
}
