import { Label, SectionHeader } from "@visorhq/ui";

import { reveal } from "../reveal.ts";

const SOON = ["Deploys", "MCP"];

const rows = [
    [
        "Routes",
        "Every endpoint, ranked.",
        "Volume, 5xx error rate and p50 / p95 / p99 for every route.",
    ],
    [
        "Errors",
        "Stack traces, grouped.",
        "The same bug folds into one issue, with emails and common secret formats masked in your process.",
    ],
    [
        "Deploys",
        "Errors started after a1f9c2e.",
        "Compare error rate and p95 before and after any deploy.",
    ],
    [
        "Alerts",
        "Once when it fires. Once when it recovers.",
        "Slack or email, with a quiet period so a problem that comes and goes cannot spam you.",
    ],
    [
        "MCP",
        "Evidence for your coding agent.",
        "Read-only tools scoped to a key. Visor never touches your code.",
    ],
    [
        "Self-host",
        "Postgres, server, web. Nothing else.",
        "One compose file to try it on your machine. No Redis, no queue, no vendor.",
    ],
];

export function WhatYouGet() {
    return (
        <section>
            <SectionHeader
                index="02"
                title="What you get"
                note="The parts that matter. No dashboard theatre."
            />
            <div className="flex flex-col border-b border-line">
                {rows.map(([label, title, body], i) => (
                    <div
                        key={label}
                        {...reveal(i)}
                        className={`grid grid-cols-1 gap-2 px-6 py-6 md:grid-cols-[120px_minmax(0,1fr)] md:items-baseline md:gap-x-6 lg:grid-cols-[160px_minmax(0,320px)_minmax(0,1fr)] lg:px-8 ${i < rows.length - 1 ? "border-b border-line" : ""}`}
                    >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:flex-col md:items-start">
                            <Label>{label}</Label>
                            {label !== undefined && SOON.includes(label) ? (
                                <span className="text-xs text-accent">Coming soon</span>
                            ) : null}
                        </div>
                        <h3 className="font-display text-xl font-bold tracking-[-0.01em] text-fg">
                            {title}
                        </h3>
                        <p className="text-[13px] leading-[1.7] text-fg-2 md:col-start-2 lg:col-start-auto">
                            {body}
                        </p>
                    </div>
                ))}
            </div>
        </section>
    );
}
