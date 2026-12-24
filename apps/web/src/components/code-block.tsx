import type { ReactNode } from "react";

import { CopyButton } from "./copy-button.tsx";

export function CodeBlock({
    file,
    code,
    children,
}: {
    file: string;
    code: string;
    children: ReactNode;
}) {
    return (
        <div className="border border-line-strong bg-bg">
            <div className="flex items-center justify-between border-b border-line">
                <span className="px-[18px] py-2.5 text-xs text-muted">{file}</span>
                <CopyButton text={code} />
            </div>
            <pre className="overflow-x-auto px-5 py-4 text-[13px] leading-[1.8] text-fg">
                {children}
            </pre>
        </div>
    );
}
