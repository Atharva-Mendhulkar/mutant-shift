import { useEffect, useState } from "react";
import shiftLog from "../data/shift-log.json";

interface ShiftEvent {
  readonly ts: string;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

const events = shiftLog as readonly ShiftEvent[];

const REPO_URL = "https://github.com/Atharva-Mendhulkar/mutant-shift";

export default function ShiftTimeline() {
  const [selectedIdx, setSelectedIdx] = useState(events.length > 0 ? 0 : -1);
  const [playing, setPlaying] = useState(false);
  const current = selectedIdx >= 0 ? events[selectedIdx] : undefined;

  useEffect(() => {
    if (!playing || events.length === 0) return;
    const id = window.setInterval(() => {
      setSelectedIdx((i) => {
        if (i >= events.length - 1) {
          setPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, 650);
    return () => window.clearInterval(id);
  }, [playing]);

  function togglePlay() {
    if (selectedIdx >= events.length - 1) {
      setSelectedIdx(0);
      setPlaying(true);
    } else {
      setPlaying((p) => !p);
    }
  }

  return (
    <section id="proof" className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
      <div className="mb-10 max-w-2xl">
        <p className="text-xs uppercase tracking-[0.2em] text-[#A1A1A6]">Recorded Proof</p>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7] sm:text-5xl">
          6 hours unattended. $0 spent.
        </h2>
        <p className="mt-4 text-base text-[#A1A1A6]">
          Every metric is backed directly by the committed JSONL shift ledger, empirical StrykerJS
          re-runs, and SonarQube Cloud Quality Gates.
        </p>
      </div>

      {/* Headline proof numbers */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <a
          href={`${REPO_URL}/blob/main/runs/shift-log.jsonl`}
          target="_blank"
          rel="noreferrer"
          className="glass-card focus-ring block p-6 transition hover:bg-white/[0.09]"
        >
          <p className="text-xs uppercase tracking-widest text-[#A1A1A6]">Unattended Window</p>
          <p className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7]">6h 00m 51s</p>
          <p className="mt-2 text-xs text-[#A1A1A6]">67 events · runs/shift-log.jsonl ↗</p>
        </a>

        <a
          href={`${REPO_URL}/blob/main/runs/morning-report.md`}
          target="_blank"
          rel="noreferrer"
          className="glass-card focus-ring block p-6 transition hover:bg-white/[0.09]"
        >
          <p className="text-xs uppercase tracking-widest text-[#A1A1A6]">API Spend</p>
          <p className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7]">$0.00</p>
          <p className="mt-2 text-xs text-[#A1A1A6]">
            OpenRouter :free → Ollama failover · morning-report.md ↗
          </p>
        </a>

        <a
          href={`${REPO_URL}/blob/main/runs/shift-log.jsonl`}
          target="_blank"
          rel="noreferrer"
          className="glass-card focus-ring block p-6 transition hover:bg-white/[0.09]"
        >
          <p className="text-xs uppercase tracking-widest text-[#A1A1A6]">
            src/query.ts · Benchmark
          </p>
          <p className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7]">85.9% → 96.15%</p>
          <p className="mt-2 text-xs text-[#A1A1A6]">
            67 → 75 killed · Sonar Gate OK · shift-log.jsonl ↗
          </p>
        </a>

        <a
          href={`${REPO_URL}/blob/main/runs/morning-report.md`}
          target="_blank"
          rel="noreferrer"
          className="glass-card focus-ring block p-6 transition hover:bg-white/[0.09]"
        >
          <p className="text-xs uppercase tracking-widest text-[#A1A1A6]">
            src/parse.ts · Benchmark
          </p>
          <p className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7]">86.0% → 88.67%</p>
          <p className="mt-2 text-xs text-[#A1A1A6]">
            129 → 133 killed · Sonar Gate OK · morning-report.md ↗
          </p>
        </a>
      </div>

      {/* Interactive event scrubber */}
      {events.length > 0 && (
        <div className="glass-card mt-8 p-5 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-[#F5F5F7]">
                Shift Timeline Scrubber (Recorded)
              </h3>
              <p className="text-xs text-[#A1A1A6]">
                Event {selectedIdx + 1} of {events.length} ·{" "}
                <span className="font-mono text-[#F5F5F7]">{current?.type}</span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
                className="focus-ring rounded-full bg-[#F5F5F7] px-4 py-1 text-xs font-semibold text-[#050505] transition hover:opacity-90"
              >
                {playing ? "❚❚ Pause" : selectedIdx >= events.length - 1 ? "↺ Replay" : "▶ Play"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setSelectedIdx((i) => Math.max(0, i - 1));
                }}
                disabled={selectedIdx <= 0}
                className="focus-ring rounded-full border border-white/15 px-3 py-1 text-xs text-[#F5F5F7] disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setSelectedIdx((i) => Math.min(events.length - 1, i + 1));
                }}
                disabled={selectedIdx >= events.length - 1}
                className="focus-ring rounded-full border border-white/15 px-3 py-1 text-xs text-[#F5F5F7] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>

          <div
            className="mt-5 h-1.5 w-full overflow-hidden rounded-full bg-white/10"
            role="progressbar"
            aria-label="Shift timeline progress"
            aria-valuemin={1}
            aria-valuemax={events.length}
            aria-valuenow={selectedIdx + 1}
          >
            <div
              className="h-full rounded-full bg-[#F5F5F7] transition-all duration-300"
              style={{ width: `${((selectedIdx + 1) / Math.max(1, events.length)) * 100}%` }}
            />
          </div>

          {current && (
            <pre className="code-panel mt-4 overflow-x-auto p-4 text-xs leading-relaxed text-[#F5F5F7]">
              {JSON.stringify(current, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* Morning report closing notification card */}
      <div className="glass-card mt-8 p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-4">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-[#A1A1A6]">Morning Report</p>
            <h3 className="mt-1 text-xl font-semibold text-[#F5F5F7]">
              Mutant Shift Overnight Summary
            </h3>
          </div>
          <span className="status-killed rounded-full px-3 py-1 text-xs font-medium">
            COMPLETED · $0.0000
          </span>
        </div>
        <div className="mt-4 grid gap-4 text-sm text-[#A1A1A6] sm:grid-cols-3">
          <div>
            <p className="text-xs uppercase tracking-wider">Verified Kills</p>
            <p className="mt-1 text-lg font-medium text-[#F5F5F7]">
              +11 Mutants Killed (Stryker Proof)
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wider">Anti-Cheat Guard</p>
            <p className="mt-1 text-lg font-medium text-[#F5F5F7]">5 Rejections Reverted</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wider">Failover</p>
            <p className="mt-1 text-lg font-medium text-[#F5F5F7]">
              4x 429 Backoff → Ollama qwen3.5:9b
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
