import { useEffect, useState } from "react";

import { cx } from "@visorhq/ui";

import {
    browserThemeStorage,
    readThemeChoice,
    resolveTheme,
    writeThemeChoice,
} from "../theme/theme.ts";
import type { ThemeChoice } from "../theme/theme.ts";

const OPTIONS: { choice: ThemeChoice; label: string }[] = [
    { choice: "system", label: "System theme" },
    { choice: "light", label: "Light theme" },
    { choice: "dark", label: "Dark theme" },
];

function SystemGlyph() {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <rect x="2" y="3" width="12" height="8" />
            <path d="M6 14h4" />
            <path d="M8 11v3" />
        </svg>
    );
}

function LightGlyph() {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <circle cx="8" cy="8" r="3" />
            <path d="M8 1v2" />
            <path d="M8 13v2" />
            <path d="M1 8h2" />
            <path d="M13 8h2" />
            <path d="m3 3 1.4 1.4" />
            <path d="m11.6 11.6 1.4 1.4" />
            <path d="m13 3-1.4 1.4" />
            <path d="M4.4 11.6 3 13" />
        </svg>
    );
}

function DarkGlyph() {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" />
        </svg>
    );
}

const GLYPHS: Record<ThemeChoice, () => React.JSX.Element> = {
    system: SystemGlyph,
    light: LightGlyph,
    dark: DarkGlyph,
};

export function ThemeToggle() {
    const [choice, setChoice] = useState<ThemeChoice>(() => readThemeChoice(browserThemeStorage()));

    useEffect(() => {
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        const apply = () => {
            document.documentElement.dataset.theme = resolveTheme(choice, media.matches);
        };

        apply();

        if (choice !== "system") return;

        media.addEventListener("change", apply);
        return () => media.removeEventListener("change", apply);
    }, [choice]);

    function choose(next: ThemeChoice) {
        setChoice(next);
        writeThemeChoice(browserThemeStorage(), next);
    }

    return (
        <div
            role="group"
            aria-label="Theme"
            className="flex shrink-0 border border-line-strong bg-surface"
        >
            {OPTIONS.map((option) => {
                const Glyph = GLYPHS[option.choice];
                const active = choice === option.choice;

                return (
                    <button
                        key={option.choice}
                        type="button"
                        aria-pressed={active}
                        aria-label={option.label}
                        title={option.label}
                        onClick={() => choose(option.choice)}
                        className={cx(
                            "flex size-8 cursor-pointer items-center sm:size-6 justify-center border-l border-line-strong first:border-l-0 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-focus",
                            active ? "bg-accent text-accent-fg" : "text-fg-2 hover:text-fg",
                        )}
                    >
                        <Glyph />
                    </button>
                );
            })}
        </div>
    );
}
