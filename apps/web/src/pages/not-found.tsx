import { Link } from "react-router";

export function NotFound() {
    return (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-6 text-fg">
            <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em]">
                Not found
            </h1>
            <p className="text-[13px] text-fg-2">
                <Link to="/" className="text-fg underline underline-offset-4">
                    Back to the dashboard
                </Link>
            </p>
        </main>
    );
}
