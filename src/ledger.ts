import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Clock, LedgerEvent } from "./types.js";

export function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

export function appendLedgerEvent(runsDir: string, event: Omit<LedgerEvent, "ts">): void {
  mkdirSync(runsDir, { recursive: true });
  const logPath = join(runsDir, "shift-log.jsonl");
  const entry: LedgerEvent = { ts: new Date().toISOString(), ...event };
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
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
