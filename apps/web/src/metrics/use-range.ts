import { useSearchParams } from "react-router";

import type { Range } from "../api/metrics.ts";
import { DEFAULT_RANGE, parseRange } from "./format.ts";

export function useRange(): [Range, (next: Range) => void] {
    const [params, setParams] = useSearchParams();
    const range = parseRange(params.get("range"));

    function setRange(next: Range) {
        setParams(
            (current) => {
                const updated = new URLSearchParams(current);
                if (next === DEFAULT_RANGE) updated.delete("range");
                else updated.set("range", next);
                return updated;
            },
            { replace: true },
        );
    }

    return [range, setRange];
}
