import { Label, SectionHeader } from "@visorhq/ui";

import { reveal } from "../reveal.ts";

const steps = [
    {
        tag: "01 / Install",
        title: "Add two lines.",
        body: "One before your routes records requests, one after them records errors. Both are batched and sent in the background, so your app never waits on Visor.",
    },
    {
        tag: "02 / Watch",
        title: "See what is slow and what is breaking.",
        body: "Latency, error rate and traffic for every route. Errors are grouped by bug with their stack traces, and a fixed bug that returns reopens by itself.",
    },
    {
        tag: "03 / Fix (coming soon)",
        title: "Hand the evidence to your agent.",
        body: "Your coding agent will read the failing route and stack over MCP, fix the code, then check Visor to confirm the fix held.",
    },
];

export function HowItWorks() {
    return (
        <section id="how-it-works">
            <SectionHeader
                index="01"
                title="How it works"
                note="Three steps. Nothing else runs in your stack."
            />
            <div className="border-b border-line px-6 pt-12 pb-14 lg:px-14">
                <div className="grid grid-cols-1 gap-10 md:grid-cols-3">
                    {steps.map((s, i) => (
                        <div
                            key={s.tag}
                            {...reveal(i)}
                            className="relative flex flex-col gap-4 border-t border-line-strong pt-8"
                        >
                            <span className="absolute top-[-6px] left-0 size-[11px] bg-accent" />
                            <Label className="text-accent">{s.tag}</Label>
                            <h3 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                                {s.title}
                            </h3>
                            <p className="text-[13px] leading-[1.75] text-fg-2">{s.body}</p>
                        </div>
                    ))}
                </div>
            </div>
        </section>
    );
}
