import { describe, expect, it } from "vitest";

import {
    THEME_STORAGE_KEY,
    parseThemeChoice,
    readThemeChoice,
    resolveTheme,
    writeThemeChoice,
} from "./theme.ts";

describe("parseThemeChoice", () => {
    it("keeps every known choice", () => {
        expect(parseThemeChoice("system")).toBe("system");
        expect(parseThemeChoice("light")).toBe("light");
        expect(parseThemeChoice("dark")).toBe("dark");
    });

    it("falls back to system for missing or unknown values", () => {
        expect(parseThemeChoice(null)).toBe("system");
        expect(parseThemeChoice("")).toBe("system");
        expect(parseThemeChoice("sepia")).toBe("system");
    });
});

describe("resolveTheme", () => {
    it("follows the system preference for system", () => {
        expect(resolveTheme("system", true)).toBe("dark");
        expect(resolveTheme("system", false)).toBe("light");
    });

    it("keeps an explicit choice regardless of the system preference", () => {
        expect(resolveTheme("light", true)).toBe("light");
        expect(resolveTheme("dark", false)).toBe("dark");
    });
});

function storage(initial: string | null) {
    let value = initial;

    return {
        getItem: (key: string) => (key === THEME_STORAGE_KEY ? value : null),
        setItem: (key: string, next: string) => {
            if (key === THEME_STORAGE_KEY) value = next;
        },
        read: () => value,
    };
}

describe("readThemeChoice", () => {
    it("reads the stored choice", () => {
        expect(readThemeChoice(storage("light"))).toBe("light");
    });

    it("is system when storage is missing or holds junk", () => {
        expect(readThemeChoice(undefined)).toBe("system");
        expect(readThemeChoice(storage("sepia"))).toBe("system");
    });

    it("is system when reading throws", () => {
        const throwing = {
            getItem: () => {
                throw new Error("blocked");
            },
            setItem: () => undefined,
        };

        expect(readThemeChoice(throwing)).toBe("system");
    });
});

describe("writeThemeChoice", () => {
    it("stores the choice", () => {
        const target = storage(null);

        writeThemeChoice(target, "dark");

        expect(target.read()).toBe("dark");
    });

    it("swallows a missing or blocked storage", () => {
        const throwing = {
            getItem: () => null,
            setItem: () => {
                throw new Error("blocked");
            },
        };

        expect(() => writeThemeChoice(undefined, "light")).not.toThrow();
        expect(() => writeThemeChoice(throwing, "light")).not.toThrow();
    });
});
