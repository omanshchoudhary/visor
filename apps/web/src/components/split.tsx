import type { ReactNode } from "react";

export function Split({ children, aside }: { children: ReactNode; aside: ReactNode }) {
    return (
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)] lg:gap-x-16">
            <div className="flex min-w-0 flex-col gap-10">{children}</div>
            {aside === null ? null : <div className="flex min-w-0 flex-col gap-10">{aside}</div>}
        </div>
    );
}
