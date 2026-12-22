import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Clock, LedgerEvent, SpendEntry } from "./types.js";

const SECRET_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly replacement: string }> = [
  { pattern: /\bghp_[A-Za-z0-9_]+/g, replacement: "[REDACTED]" },
  { pattern: /\bghs_[A-Za-z0-9_]+/g, replacement: "[REDACTED]" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]+/g, replacement: "[REDACTED]" },
  { pattern: /(?<![A-Za-z0-9-])sk-[A-Za-z0-9_-]{8,}/g, replacement: "[REDACTED]" },
  { pattern: /\bsqu_[A-Za-z0-9_]+/g, replacement: "[REDACTED]" },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, replacement: "Bearer [REDACTED]" },
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const rule of SECRET_PATTERNS) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactValue(v);
    }
    return out;
  }
  return value;
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

export function appendLedgerEvent(runsDir: string, event: Omit<LedgerEvent, "ts">): void {
  mkdirSync(runsDir, { recursive: true });
  const logPath = join(runsDir, "shift-log.jsonl");
  const entry: LedgerEvent = {
    ts: new Date().toISOString(),
    type: event.type,
    data: redactValue(event.data) as Record<string, unknown>,
  };
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
}

export function recordSpendEvent(runsDir: string, entry: SpendEntry): void {
  appendLedgerEvent(runsDir, {
    type: "spend",
    data: {
      provider: entry.provider,
      model: entry.model,
      usd: entry.usd,
      stage: entry.stage,
      ...(entry.inputTokens !== undefined ? { inputTokens: entry.inputTokens } : {}),
      ...(entry.outputTokens !== undefined ? { outputTokens: entry.outputTokens } : {}),
      ...(entry.estimatedCostUsd !== undefined ? { estimatedCostUsd: entry.estimatedCostUsd } : {}),
      ...(entry.backend !== undefined ? { backend: entry.backend } : {}),
    },
  });
}

export function readLedgerEvents(runsDir: string): readonly LedgerEvent[] {
  const logPath = join(runsDir, "shift-log.jsonl");
  try {
    const raw = readFileSync(logPath, "utf8");
    const events: LedgerEvent[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        events.push(JSON.parse(trimmed) as LedgerEvent);
      }
    }
    return events;
  } catch {
    return [];
  }
}

export async function withRateLimitBackoff<T>(
  fn: () => Promise<T>,
  runsDir: string,
  clock: Clock,
  maxRetries = 3,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimit = msg.includes("429") || msg.toLowerCase().includes("rate limit");
      if (!isRateLimit || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = 2000 * 2 ** attempt;
      appendLedgerEvent(runsDir, {
        type: "rate_limit_backoff",
        data: { attempt: attempt + 1, delayMs, reason: msg },
      });
      attempt += 1;
      await clock.sleep(delayMs);
    }
  }
}
