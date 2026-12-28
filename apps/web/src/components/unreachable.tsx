export function Unreachable() {
    return (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-6 text-center text-fg">
            <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em]">
                Can't reach Visor
            </h1>
            <p role="status" className="text-[13px] leading-[1.7] text-fg-2">
                The server isn't answering. Trying again every few seconds.
            </p>
        </main>
    );
}
