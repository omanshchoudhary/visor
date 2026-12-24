import { Button, Label, SectionHeader } from "@visorhq/ui";

import { registerUrl } from "../app-url.ts";

import { reveal } from "../reveal.ts";

const hostedSteps = [
    "Create an account and a project. No card needed.",
    "Copy the ingest key from the project page.",
    "Run pnpm add @visorhq/node and add two lines around your routes.",
    "The setup screen flips to live when the first batch arrives.",
];

const compose = [
    ["$", "git clone https://github.com/omanshchoudhary/visor"],
    ["$", "cd visor"],
    ["$", "docker compose up"],
    ["#", "Dashboard on localhost:8080 · migrations run on start"],
];

export function WaysIn() {
    return (
        <section id="self-host">
            <SectionHeader
                index="05"
                title="Pick a way in"
                note="Try the hosted demo, or run it yourself in one command."
            />
            <div className="grid grid-cols-1 border-b border-line lg:grid-cols-2">
                <div
                    {...reveal(0)}
                    className="flex flex-col gap-5 border-b border-line px-6 py-12 lg:border-r lg:border-b-0 lg:pr-10 lg:pl-14"
                >
                    <Label className="text-accent">Hosted</Label>
                    <h2 className="font-display text-[32px] leading-[1.05] font-bold tracking-[-0.03em] text-fg">
                        Sign up, paste the key, watch the first event land.
                    </h2>
                    <ol className="flex flex-col gap-2.5 text-[13px] leading-[1.6] text-fg-2">
                        {hostedSteps.map((s, i) => (
                            <li key={s} className="flex gap-3.5">
                                <span className="text-muted">{i + 1}</span>
                                <span>{s}</span>
                            </li>
                        ))}
                    </ol>
                    {registerUrl && (
                        <div className="flex flex-wrap gap-3">
                            <Button href={registerUrl}>Create an account</Button>
                        </div>
                    )}
                    <p className="text-xs leading-[1.6] text-muted">
                        Hosted runs on a free demo server: slow, no email, and data may be wiped.
                        Use it to try Visor, not for production. If it helps you,{" "}
                        <a
                            href="https://buymeacoffee.com/omanshchoudhary"
                            className="text-fg-2 underline decoration-line-strong underline-offset-[3px] hover:decoration-accent"
                        >
                            buy me a coffee
                        </a>{" "}
                        to keep it running.
                    </p>
                </div>
                <div {...reveal(1)} className="flex flex-col gap-5 px-6 py-12 lg:pr-14 lg:pl-10">
                    <Label className="text-accent">Self-host</Label>
                    <h2 className="font-display text-[32px] leading-[1.05] font-bold tracking-[-0.03em] text-fg">
                        Your server. Your data. One command.
                    </h2>
                    <div className="flex flex-col overflow-x-auto border border-line-strong bg-panel px-5 py-[18px] text-[13px] leading-8 whitespace-nowrap text-fg">
                        {compose.map(([prompt, text]) => (
                            <div
                                key={text}
                                className={`flex gap-2.5 ${prompt === "#" ? "text-muted" : ""}`}
                            >
                                <span className="text-muted">{prompt}</span>
                                <span>{text}</span>
                            </div>
                        ))}
                    </div>
                    <p className="text-[13px] leading-[1.7] text-fg-2">
                        Postgres, the server and the dashboard, all on your machine. That's the
                        quick way to try it. For a real server with HTTPS, backups and your own
                        passwords, follow the{" "}
                        <a
                            href="https://github.com/omanshchoudhary/visor/blob/main/docs/self-hosting.md"
                            className="text-fg underline underline-offset-4"
                        >
                            self-hosting guide
                        </a>
                        .
                    </p>
                </div>
            </div>
        </section>
    );
}
