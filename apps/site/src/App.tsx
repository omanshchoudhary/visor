import { Agents } from "./sections/agents.tsx";
import { Cta } from "./sections/cta.tsx";
import { Footer } from "./sections/footer.tsx";
import { Hero } from "./sections/hero.tsx";
import { HowItWorks } from "./sections/how-it-works.tsx";
import { Nav } from "./sections/nav.tsx";
import { Sdk } from "./sections/sdk.tsx";
import { WaysIn } from "./sections/ways-in.tsx";
import { WhatYouGet } from "./sections/what-you-get.tsx";

export function App() {
    return (
        <div className="min-h-screen overflow-x-hidden bg-bg text-fg">
            <Nav />
            <main className="mx-auto max-w-[1200px] border-x border-line">
                <Hero />
                <HowItWorks />
                <WhatYouGet />
                <Sdk />
                <Agents />
                <WaysIn />
                <Cta />
                <Footer />
            </main>
        </div>
    );
}
