import { cx } from "@visorhq/ui";

import { RANGES } from "../api/metrics.ts";
import type { Range } from "../api/metrics.ts";
import { RANGE_NAMES } from "../metrics/format.ts";

export function RangeChips({ range, onChange }: { range: Range; onChange: (next: Range) => void }) {
    return (
        <div role="group" aria-label="Time range" className="flex flex-wrap">
            {RANGES.map((option) => (
                <button
                    key={option}
                    type="button"
                    aria-pressed={option === range}
                    title={RANGE_NAMES[option]}
                    onClick={() => onChange(option)}
                    className={cx(
                        "-ml-px border px-3.5 py-2 text-xs first:ml-0 focus-visible:relative focus-visible:outline-2 focus-visible:outline-focus",
                        option === range
                            ? "z-[1] border-accent-text bg-accent text-accent-fg"
                            : "border-line-strong text-fg-2 hover:text-fg",
                    )}
                >
                    {option}
                </button>
            ))}
        </div>
    );
}
