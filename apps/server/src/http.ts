export function bearerToken(authorization: string | undefined): string | undefined {
    const [scheme, token] = authorization?.split(" ") ?? [];

    if (scheme?.toLowerCase() !== "bearer" || !token) {
        return undefined;
    }

    return token;
}
