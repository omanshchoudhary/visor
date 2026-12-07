export type Theme = "light" | "dark";
export type ThemeChoice = "system" | Theme;

export const THEME_STORAGE_KEY = "visor-theme";

const CHOICES: ThemeChoice[] = ["system", "light", "dark"];

export function parseThemeChoice(value: string | null): ThemeChoice {
    return CHOICES.find((choice) => choice === value) ?? "system";
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): Theme {
    if (choice === "system") return prefersDark ? "dark" : "light";

    return choice;
}

type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

export function readThemeChoice(storage: ThemeStorage | undefined): ThemeChoice {
    if (storage === undefined) return "system";

    try {
        return parseThemeChoice(storage.getItem(THEME_STORAGE_KEY));
    } catch {
        return "system";
    }
}

export function writeThemeChoice(storage: ThemeStorage | undefined, choice: ThemeChoice): void {
    if (storage === undefined) return;

    try {
        storage.setItem(THEME_STORAGE_KEY, choice);
    } catch {
        return;
    }
}

export function browserThemeStorage(): ThemeStorage | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}
