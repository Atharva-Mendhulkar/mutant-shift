import { useEffect, useState } from "react";
import { GlassProvider } from "@/components/glassyui/glass-provider";
import { GlassHeader } from "@/components/glassyui/glass-header";
import { GlassUptimeBar, type GlassUptimeDay } from "@/components/glassyui/glass-uptime-bar";
import HalftoneWordmarkFooter from "@/components/ui/halftone-wordmark-footer";
import Hero, { Logo } from "./components/Hero.tsx";
import GuardPlayground from "./components/GuardPlayground.tsx";
import InstallHub from "./components/InstallHub.tsx";
import ShiftTimeline from "./components/ShiftTimeline.tsx";

const REPO_URL = "https://github.com/Atharva-Mendhulkar/mutant-shift";
const MARKETPLACE_URL = "https://github.com/marketplace/actions/mutant-shift";
const GITHUB_PROFILE = "https://github.com/Atharva-Mendhulkar";
const X_PROFILE = "https://x.com/atharvarta";

const SHIFT_BAR_DAYS: GlassUptimeDay[] = [
  { date: "src/encoding.ts", uptime: 95.35, incidents: 1, note: "1 guard rejection" },
  { date: "src/parse.ts", uptime: 88.67, incidents: 0, note: "129 → 133 killed (86% → 88.67%)" },
  { date: "src/utils.ts", uptime: 84.47, incidents: 3, note: "Ollama failover active" },
  { date: "src/query.ts", uptime: 96.15, incidents: 0, note: "67 → 75 killed (85.9% → 96.15%)" },
  { date: "src/url.ts", uptime: 75.56, incidents: 0, note: "Baseline recorded" },
  { date: "src/punycode.ts", uptime: 73.89, incidents: 1, note: "Baseline recorded" },
];

const HOW_IT_WORKS = [
  {
    step: "01",
    title: "Find the mutant",
    desc: "StrykerJS mutates one TypeScript/Vitest file at a time and ranks surviving bugs by Tier.",
  },
  {
    step: "02",
    title: "Write a test",
    desc: "Tirion or OpenAI-compat generates focused assertions inside a token-stripped sandbox.",
  },
  {
    step: "03",
    title: "Guard the diff",
    desc: "Static guard rejects src/ edits, .skip, NOSONAR, snapshots, fetch(, and weak matchers.",
  },
  {
    step: "04",
    title: "Prove the kill",
    desc: "2x Vitest flake check + StrykerJS re-run must flip Survived -> Killed before commit.",
  },
];

const TRUST_CARDS = [
  {
    title: "Test files only",
    desc: "Any edit outside test/, tests/, or *.test.ts/*.spec.ts triggers an immediate git reset.",
  },
  {
    title: "Static guard",
    desc: "Blocks .skip, .only, .todo, NOSONAR, snapshots, child_process, fetch(, and weak-only matchers.",
  },
  {
    title: "Proof by re-run",
    desc: "Expect(1).toBe(1) passes the static guard, then fails the mandatory StrykerJS kill proof.",
  },
  {
    title: "No auto-merge",
    desc: "Never pushes without --open-pr, opens Draft PRs only, and never calls gh pr merge.",
  },
];

export default function App() {
  const [flipped, setFlipped] = useState(false);
  const [scrollLight, setScrollLight] = useState(0);

  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const onScroll = () => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrollLight(Math.min(1, window.scrollY / max));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const bgRgb = Math.round(5 + scrollLight * 15);

  return (
    <GlassProvider defaultTheme="dark">
      <div
        className="relative min-h-screen text-[#F5F5F7]"
        style={{ backgroundColor: `rgb(${bgRgb}, ${bgRgb}, ${bgRgb})` }}
      >
        {/* PRD ambient grey light blobs + grain for the rest of the page */}
        <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
          <div
            className="absolute -top-40 left-1/4 h-[520px] w-[520px] rounded-full opacity-20 blur-[140px]"
            style={{ background: "radial-gradient(circle, #ffffff 0%, transparent 70%)" }}
          />
          <div
            className="absolute top-1/2 -right-32 h-[460px] w-[460px] rounded-full opacity-15 blur-[140px]"
            style={{ background: "radial-gradient(circle, #d4d4d8 0%, transparent 70%)" }}
          />
        </div>
        <div className="grain-overlay" />

        <GlassHeader
          condenseOnScroll
          brand={
            <a
              href="#"
              className="focus-ring inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-[#F5F5F7]"
            >
              <Logo size={22} />
              <span>mutant-shift</span>
            </a>
          }
          actions={
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="focus-ring rounded-full border border-white/20 px-3.5 py-1 text-xs font-medium text-[#F5F5F7] hover:bg-white/10"
            >
              GitHub ↗
            </a>
          }
        >
          <a href="#how">How it works</a>
          <a href="#playground">Playground</a>
          <a href="#proof">Proof</a>
          <a href="#get-it">Get it</a>
        </GlassHeader>

        <main className="relative z-10">
          {/* 1. Full-viewport Hero with double-helix ascii-art */}
          <Hero />

          {/* 2. How it works + The Flip */}
          <section id="how" className="relative z-10 mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
            <div className="mb-12">
              <GlassUptimeBar
                days={SHIFT_BAR_DAYS}
                label="6h Overnight Shift · Mutation Score Across ufo-fork Modules"
                thresholds={{ ok: 88, warn: 75 }}
              />
            </div>
            <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-[#A1A1A6]">How it works</p>
                <h2 className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7] sm:text-5xl">
                  Four gates. Zero trust required.
                </h2>
              </div>

              {/* Signature idea: The flip */}
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className={`focus-ring rounded-2xl px-5 py-3 text-left transition ${
                  flipped ? "status-killed" : "status-survived"
                }`}
              >
                <span className="block text-[11px] uppercase tracking-widest text-[#A1A1A6]">
                  Click to test flip
                </span>
                <span className="mt-1 block font-mono text-sm font-semibold">
                  {flipped ? "✓ KILLED (Stryker verified)" : "◇ SURVIVED (click to harden)"}
                </span>
              </button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {HOW_IT_WORKS.map((item) => (
                <div key={item.step} className="glass-card p-6">
                  <span className="font-mono text-xs text-[#A1A1A6]">{item.step}</span>
                  <h3 className="mt-3 text-lg font-semibold text-[#F5F5F7]">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#A1A1A6]">{item.desc}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Guard Playground */}
          <div className="relative z-10">
            <GuardPlayground />
          </div>

          {/* 4. Proof & Shift Timeline */}
          <div className="relative z-10">
            <ShiftTimeline />
          </div>

          {/* 5. Install Hub */}
          <div className="relative z-10">
            <InstallHub />
          </div>

          {/* 6. Trust */}
          <section id="trust" className="relative z-10 mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
            <div className="mb-10 max-w-2xl">
              <p className="text-xs uppercase tracking-[0.2em] text-[#A1A1A6]">Trust Model</p>
              <h2 className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7] sm:text-5xl">
                Safe to run while you sleep.
              </h2>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {TRUST_CARDS.map((card) => (
                <div key={card.title} className="glass-card p-6">
                  <h3 className="text-base font-semibold text-[#F5F5F7]">{card.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#A1A1A6]">{card.desc}</p>
                </div>
              ))}
            </div>

            <div className="mt-8 flex flex-wrap gap-4 text-xs text-[#A1A1A6]">
              <a
                href={`${REPO_URL}/blob/main/SECURITY.md`}
                target="_blank"
                rel="noreferrer"
                className="focus-ring underline decoration-white/30 underline-offset-4 hover:text-white"
              >
                Read SECURITY.md ↗
              </a>
              <a
                href="https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift"
                target="_blank"
                rel="noreferrer"
                className="focus-ring underline decoration-white/30 underline-offset-4 hover:text-white"
              >
                SonarQube Cloud (Quality Gate OK) ↗
              </a>
            </div>
          </section>
        </main>

        {/* Smooth continuous fade into the halftone footer */}
        <div
          aria-hidden="true"
          className="pointer-events-none relative z-10 h-32 w-full"
          style={{ background: "linear-gradient(to bottom, transparent 0%, #050505 100%)" }}
        />

        <HalftoneWordmarkFooter
          wordmark="mutant-shift"
          label="Atharva Mendhulkar"
          meta="MIT License · 2026"
          preset="night"
          palette={{ background: "#050505", ink: "#f5f5f7", warm: "#a1a1aa" }}
          height="460px"
          columns={[
            {
              title: "Project",
              links: [
                { label: "GitHub Repo", href: REPO_URL },
                { label: "GitHub Marketplace", href: MARKETPLACE_URL },
                { label: "SECURITY.md", href: `${REPO_URL}/blob/main/SECURITY.md` },
                {
                  label: "SonarQube Cloud",
                  href: "https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift",
                },
              ],
            },
            {
              title: "Proof",
              links: [
                { label: "Shift Log (67 events)", href: `${REPO_URL}/blob/main/runs/shift-log.jsonl` },
                { label: "Morning Report", href: `${REPO_URL}/blob/main/runs/morning-report.md` },
                {
                  label: "SonarQube Gate",
                  href: "https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift",
                },
              ],
            },
            {
              title: "Links",
              links: [
                { label: "GitHub", href: GITHUB_PROFILE },
                { label: "X / Twitter", href: X_PROFILE },
              ],
            },
          ]}
        />
      </div>
    </GlassProvider>
  );
}
