const PRIVATE_KEY =
    /-----BEGIN [^\r\n]{0,200}?PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]{0,200}?PRIVATE KEY-----|$)/g;
const JWT = /\b(eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){0,2})/g;
const BEARER = /\bBearer[ \t]+[A-Za-z0-9._~+/-]+={0,2}/gi;
const KEY_FORMATS = new RegExp(
    `\\b(?:${[
        "visor_(?:ingest|read)_[A-Za-z0-9_-]+",
        "[sr]k_(?:live|test|proj)_[A-Za-z0-9_-]+",
        "sk-[A-Za-z0-9_-]+",
        "gh[pousr]_[A-Za-z0-9]+",
        "github_pat_[A-Za-z0-9_]+",
        "glpat-[A-Za-z0-9_-]+",
        "npm_[A-Za-z0-9]{20,}",
        "hf_[A-Za-z0-9]{20,}",
        "whsec_[A-Za-z0-9+/=_-]+",
        "xox[bp]-[A-Za-z0-9-]+",
        "SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}",
        "A[KS]IA[A-Z0-9]{16}",
        "AIza[A-Za-z0-9_-]+",
    ].join("|")})(?![A-Za-z0-9])`,
    "g",
);
const HEADER_PREFIX = /\b(authorization|set-cookie|cookie)(\\?["'`]?)([ \t]*[=:][ \t]*)/gi;
const SECRET_PREFIX =
    /\b([A-Za-z0-9_]*(?:password|passwd|pwd|passphrase|secret|token|pass|(?:api|secret|access|signing|encryption)[_-]?key|private[-_ ]?key|credentials?))(?![A-Za-z0-9_])(\\?["'`]?)([ \t]*(?:=>|[=:])[ \t]*)/gi;
const EMAIL_DOMAIN =
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?){0,10}\.(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{0,57}[A-Za-z0-9])$/;
const TAIL_LIMIT = 512;
const VERSION_PREFIX = /^\d+\.\d+\.\d+/;
const CARD = /(?<![A-Za-z0-9.-])([2-6](?:[ -]?\d){13,18})(?![A-Za-z0-9-]|\.\d)/g;

function isAlpha(code: number): boolean {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isWordChar(code: number): boolean {
    return isAlpha(code) || (code >= 48 && code <= 57) || code === 95;
}

function isSchemeChar(code: number): boolean {
    return isAlpha(code) || (code >= 48 && code <= 57) || code === 43 || code === 46 || code === 45;
}

function isAsciiWhitespace(code: number): boolean {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
}

function isUrlAuthorityEnd(text: string, index: number): boolean {
    const code = text.charCodeAt(index);
    return (
        code === 47 ||
        code === 63 ||
        code === 35 ||
        code === 34 ||
        code === 39 ||
        code === 60 ||
        code === 62 ||
        isAsciiWhitespace(code) ||
        (code > 127 && /\s/.test(text[index] ?? ""))
    );
}

function isSecretValueStop(text: string, index: number): boolean {
    const code = text.charCodeAt(index);
    return (
        code === 38 ||
        code === 44 ||
        code === 59 ||
        code === 125 ||
        code === 93 ||
        code === 34 ||
        code === 39 ||
        isAsciiWhitespace(code) ||
        (code > 127 && /\s/.test(text[index] ?? ""))
    );
}

function isEmailLocalChar(code: number): boolean {
    return (
        isWordChar(code) ||
        code === 33 ||
        code === 35 ||
        code === 36 ||
        code === 37 ||
        code === 38 ||
        code === 39 ||
        code === 42 ||
        code === 43 ||
        code === 45 ||
        code === 46 ||
        code === 61 ||
        code === 63 ||
        code === 94 ||
        code === 96 ||
        code === 123 ||
        code === 124 ||
        code === 125 ||
        code === 126
    );
}

function isDomainChar(code: number): boolean {
    return isAlpha(code) || (code >= 48 && code <= 57) || code === 45 || code === 46;
}

function findLineEnd(text: string, start: number): number {
    const lf = text.indexOf("\n", start);
    const cr = text.indexOf("\r", start);
    if (lf === -1) return cr === -1 ? text.length : cr;
    if (cr === -1) return lf;
    return Math.min(lf, cr);
}

function scanQuotedValue(
    text: string,
    start: number,
    lineEnd: number,
): { openQuote: string; closeQuote: string; nextIndex: number } | null {
    const first = text.charCodeAt(start);
    let openQuote: string;
    let escaped = false;

    if (first === 92 && start + 1 < lineEnd && text.charCodeAt(start + 1) === 34) {
        openQuote = '\\"';
        escaped = true;
    } else if (first === 34 || first === 39 || first === 96) {
        openQuote = text[start] ?? "";
    } else {
        return null;
    }

    const quoteCode = escaped ? 34 : first;
    let i = start + openQuote.length;

    while (i < lineEnd) {
        const code = text.charCodeAt(i);
        if (code === 92) {
            let slashes = 0;
            while (i + slashes < lineEnd && text.charCodeAt(i + slashes) === 92) {
                slashes += 1;
            }
            if (i + slashes < lineEnd && text.charCodeAt(i + slashes) === quoteCode) {
                if (escaped ? slashes % 4 === 1 : slashes % 2 === 0) {
                    return {
                        openQuote,
                        closeQuote: openQuote,
                        nextIndex: i + slashes + 1,
                    };
                }
                i += slashes + 1;
                continue;
            }
            i += slashes;
            continue;
        }
        if (!escaped && code === quoteCode) {
            return { openQuote, closeQuote: openQuote, nextIndex: i + 1 };
        }
        i += 1;
    }

    return { openQuote, closeQuote: "", nextIndex: lineEnd };
}

function scrubUrlCredentials(text: string): string {
    let result = "";
    let pos = 0;

    while (pos < text.length) {
        const marker = text.indexOf("://", pos);
        if (marker === -1) {
            result += text.slice(pos);
            break;
        }

        let schemeStart = marker;
        const schemeLimit = Math.max(0, marker - 64);
        while (schemeStart > schemeLimit && isSchemeChar(text.charCodeAt(schemeStart - 1))) {
            schemeStart -= 1;
        }

        const schemeTooLong = schemeStart > 0 && isSchemeChar(text.charCodeAt(schemeStart - 1));
        const authorityStart = marker + 3;
        if (schemeStart === marker || schemeTooLong || !isAlpha(text.charCodeAt(schemeStart))) {
            result += text.slice(pos, authorityStart);
            pos = authorityStart;
            continue;
        }

        let i = authorityStart;
        let firstColon = -1;
        let lastAt = -1;
        while (i < text.length && !isUrlAuthorityEnd(text, i)) {
            const code = text.charCodeAt(i);
            if (code === 58 && firstColon === -1) firstColon = i;
            if (code === 64) lastAt = i;
            i += 1;
        }

        if (firstColon !== -1 && lastAt > firstColon) {
            result += text.slice(pos, authorityStart);
            result += "[redacted]@";
            pos = lastAt + 1;
        } else {
            result += text.slice(pos, i);
            pos = i;
        }
    }

    return result;
}

function scanHeaderArray(
    text: string,
    start: number,
    lineEnd: number,
): { replacement: string; nextIndex: number } {
    let i = start + 1;
    let out = "[";
    let sawQuote = false;

    while (i < lineEnd) {
        const code = text.charCodeAt(i);
        if (code === 32 || code === 9 || code === 44) {
            out += text[i];
            i += 1;
            continue;
        }
        if (code === 93) {
            return { replacement: `${out}]`, nextIndex: i + 1 };
        }
        const quoted = scanQuotedValue(text, i, lineEnd);
        if (quoted !== null) {
            sawQuote = true;
            out += `${quoted.openQuote}[redacted]${quoted.closeQuote}`;
            i = quoted.nextIndex;
            continue;
        }
        if (
            text.startsWith("[redacted]", i) &&
            (i + 10 === lineEnd ||
                text.charCodeAt(i + 10) === 44 ||
                text.charCodeAt(i + 10) === 93 ||
                text.charCodeAt(i + 10) === 32 ||
                text.charCodeAt(i + 10) === 9)
        ) {
            out += "[redacted]";
            i += 10;
            continue;
        }
        let itemEnd = i;
        while (itemEnd < lineEnd) {
            const itemCode = text.charCodeAt(itemEnd);
            if (itemCode === 44 || itemCode === 93) break;
            itemEnd += 1;
        }
        out += "[redacted]";
        i = itemEnd;
    }

    return sawQuote
        ? { replacement: out, nextIndex: lineEnd }
        : { replacement: "[redacted]", nextIndex: lineEnd };
}

function scrubHeaders(text: string): string {
    let result = "";
    let pos = 0;
    let lineEnd = -1;

    while (pos < text.length) {
        HEADER_PREFIX.lastIndex = pos;
        const match = HEADER_PREFIX.exec(text);
        if (match === null) {
            result += text.slice(pos);
            break;
        }

        const valueStart = match.index + match[0].length;
        if (valueStart > lineEnd) {
            lineEnd = findLineEnd(text, valueStart);
        }
        if (valueStart >= lineEnd) {
            result += text.slice(pos, valueStart);
            pos = valueStart;
            continue;
        }

        result += text.slice(pos, valueStart);
        const quoted = scanQuotedValue(text, valueStart, lineEnd);
        if (quoted !== null) {
            result += `${quoted.openQuote}[redacted]${quoted.closeQuote}`;
            pos = quoted.nextIndex;
            continue;
        }

        if (text.startsWith("[redacted]", valueStart) && valueStart + 10 === lineEnd) {
            result += "[redacted]";
            pos = lineEnd;
            continue;
        }

        if (text.charCodeAt(valueStart) === 91) {
            const arrayResult = scanHeaderArray(text, valueStart, lineEnd);
            result += arrayResult.replacement;
            pos = arrayResult.nextIndex;
            continue;
        }

        result += "[redacted]";
        pos = lineEnd;
    }

    return result;
}

function scrubSecretValues(text: string): string {
    let result = "";
    let pos = 0;
    let lineEnd = -1;

    while (pos < text.length) {
        SECRET_PREFIX.lastIndex = pos;
        const match = SECRET_PREFIX.exec(text);
        if (match === null) {
            result += text.slice(pos);
            break;
        }

        const valueStart = match.index + match[0].length;
        if (valueStart > lineEnd) {
            lineEnd = findLineEnd(text, valueStart);
        }
        if (valueStart >= lineEnd) {
            result += text.slice(pos, valueStart);
            pos = valueStart;
            continue;
        }

        result += text.slice(pos, valueStart);
        const quoted = scanQuotedValue(text, valueStart, lineEnd);
        if (quoted !== null) {
            result += `${quoted.openQuote}[redacted]${quoted.closeQuote}`;
            pos = quoted.nextIndex;
            continue;
        }

        const startsMasked = text.startsWith("[redacted]", valueStart);

        if (text.charCodeAt(valueStart) === 91 && !startsMasked) {
            const arrayResult = scanHeaderArray(text, valueStart, lineEnd);
            result += arrayResult.replacement;
            pos = arrayResult.nextIndex;
            continue;
        }

        if (text.charCodeAt(valueStart) === 123) {
            pos = valueStart;
            continue;
        }

        let valueEnd = valueStart;
        if (startsMasked) {
            const after = valueStart + 10;
            const afterIsEnd = after === lineEnd || isSecretValueStop(text, after);
            const afterIsTrailingDot =
                after < lineEnd &&
                text.charCodeAt(after) === 46 &&
                (after + 1 === lineEnd || isSecretValueStop(text, after + 1));
            if (afterIsEnd || afterIsTrailingDot) {
                result += afterIsTrailingDot ? "[redacted]." : "[redacted]";
                pos = afterIsTrailingDot ? after + 1 : after;
                continue;
            }
            valueEnd = after;
        }

        while (valueEnd < lineEnd && !isSecretValueStop(text, valueEnd)) {
            valueEnd += 1;
        }

        if (text.charCodeAt(valueEnd - 1) === 40) {
            const argument = scanQuotedValue(text, valueEnd, lineEnd);
            if (argument !== null) {
                valueEnd = argument.nextIndex;
                if (text.charCodeAt(valueEnd) === 41) valueEnd += 1;
            }
        }

        if (valueEnd === valueStart) {
            pos = valueStart;
            continue;
        }

        const keepDot = text.charCodeAt(valueEnd - 1) === 46;
        result += keepDot ? "[redacted]." : "[redacted]";
        pos = valueEnd;
    }

    return result;
}

function luhn(value: string): boolean {
    const digits = value.replace(/[ -]/g, "");
    let sum = 0;
    let double = false;

    for (let index = digits.length - 1; index >= 0; index -= 1) {
        let digit = Number(digits[index]);
        if (double) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
        double = !double;
    }

    return sum % 10 === 0;
}

function scrubEmails(text: string): string {
    let result = "";
    let pos = 0;

    while (pos < text.length) {
        const at = text.indexOf("@", pos);
        if (at === -1) {
            result += text.slice(pos);
            break;
        }

        let localStart = at;
        const localLimit = Math.max(pos, at - 64);
        while (localStart > localLimit && isEmailLocalChar(text.charCodeAt(localStart - 1))) {
            localStart -= 1;
        }

        const localTooLong =
            localStart === at - 64 &&
            localStart > 0 &&
            isEmailLocalChar(text.charCodeAt(localStart - 1));
        const startsAtBoundary =
            localStart < at &&
            !localTooLong &&
            (localStart === 0 || !isWordChar(text.charCodeAt(localStart - 1)));

        if (!startsAtBoundary) {
            result += text.slice(pos, at + 1);
            pos = at + 1;
            continue;
        }

        let domainEnd = at + 1;
        const domainLimit = Math.min(text.length, at + 1 + 255);
        while (domainEnd < domainLimit && isDomainChar(text.charCodeAt(domainEnd))) {
            domainEnd += 1;
        }

        const domainTooLong =
            domainEnd === domainLimit &&
            domainEnd < text.length &&
            isDomainChar(text.charCodeAt(domainEnd));

        while (domainEnd > at + 1 && text.charCodeAt(domainEnd - 1) === 46) {
            domainEnd -= 1;
        }

        const domain = text.slice(at + 1, domainEnd);
        const endsAtBoundary =
            domain.length > 0 &&
            !domainTooLong &&
            (domainEnd === text.length || !isWordChar(text.charCodeAt(domainEnd)));

        if (endsAtBoundary && !VERSION_PREFIX.test(domain) && EMAIL_DOMAIN.test(domain)) {
            result += text.slice(pos, localStart);
            result += "[email]";
            pos = domainEnd;
        } else {
            result += text.slice(pos, at + 1);
            pos = at + 1;
        }
    }

    return result;
}

export function scrub(text: string): string {
    try {
        let result = String(text).replace(PRIVATE_KEY, "[redacted]");
        result = scrubUrlCredentials(result);
        result = scrubHeaders(result);
        result = result.replace(JWT, "[jwt]");
        result = result.replace(BEARER, "Bearer [redacted]");
        result = result.replace(KEY_FORMATS, "[redacted]");
        result = scrubSecretValues(result);
        result = scrubEmails(result);
        result = result.replace(CARD, (match) => (luhn(match) ? "[card]" : match));
        return result;
    } catch {
        return "[scrub failed]";
    }
}

function withoutBrokenTail(scrubbed: string, limit: number): string {
    if (scrubbed.length - limit >= TAIL_LIMIT) return scrubbed;
    if (/\[(?:redacted|jwt|email|card)\]$/.test(scrubbed)) return scrubbed;

    const window = scrubbed.slice(-TAIL_LIMIT);

    return scrubbed.slice(0, scrubbed.length - (/\S*$/.exec(window)?.[0].length ?? 0));
}

export function scrubAndCut(text: string, limit: number): string {
    try {
        const boundedLimit = Math.max(0, Math.floor(limit));
        const bounded = text.length > 4 * boundedLimit ? text.slice(0, 4 * boundedLimit) : text;
        const scrubbed = scrub(bounded);

        return bounded === text
            ? scrubbed.slice(0, boundedLimit)
            : withoutBrokenTail(scrubbed, boundedLimit).slice(0, boundedLimit);
    } catch {
        return "[scrub failed]".slice(0, Math.max(0, Math.floor(limit)));
    }
}
