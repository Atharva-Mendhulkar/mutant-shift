import { useEffect, useState } from "react";
import "./Hero.css";

const CLONE =
  "git clone https://github.com/Atharva-Mendhulkar/mutant-shift && cd mutant-shift && npm install && npm run build";

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M9 3c0 7 14 6 14 13S9 22 9 29" />
      <path d="M23 3c0 7-14 6-14 13s14 6 14 13" />
      <path d="M12.5 7.5h7M12.5 24.5h7" />
      <circle cx="16" cy="16" r="2.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default function Hero() {
  const [killed, setKilled] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    const flip = window.setInterval(() => setKilled((k) => !k), 3200);
    return () => window.clearInterval(flip);
  }, []);

  const copy = async () => {
    await navigator.clipboard?.writeText(CLONE);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <section className="ms-hero relative z-10">
      <div className="ms-grid">
        <div>
          <p className="ms-eyebrow">Mutation testing for TypeScript + Vitest</p>
          <h1>
            Passing tests
            <br />
            can <em>lie.</em>
          </h1>
          <p className="ms-sub">
            Mutant Shift plants small bugs in your code, writes tests to catch the ones that slip
            through, and re-runs StrykerJS to prove each kill.
          </p>
          <div className="ms-actions">
            <a className="ms-pill primary focus-ring" href="#playground">
              Try to cheat the guard
            </a>
            <a className="ms-pill focus-ring" href="#proof">
              See the 6-hour run
            </a>
          </div>
          <div className="ms-cmd">
            <code>$ git clone …/Atharva-Mendhulkar/mutant-shift</code>
            <button type="button" className="focus-ring" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <figure className="ms-glass">
          <figcaption>
            <span>src/query.ts</span>
            <span className={killed ? "ms-chip solid" : "ms-chip"}>
              {killed ? "✓ KILLED" : "! SURVIVED"}
            </span>
          </figcaption>
          <div className="ms-ascii-box">
            <ascii-art piece="double-helix" look="dots" />
          </div>
          <div className="ms-code">
            <code>
              {killed
                ? 'expect(q).not.toHaveProperty("constructor")'
                : 'key !== "constructor"   // tests still pass'}
            </code>
            <small>Illustration</small>
          </div>
        </figure>
      </div>
    </section>
  );
}
