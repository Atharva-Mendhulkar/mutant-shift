import { createHash } from "node:crypto";
import { OmegaRuntime } from "@future-agi/omega-core";
import type { MutantCluster, MutantRecord } from "./types.js";

function computeBatchHash(mutants: readonly MutantRecord[]): string {
  const keys = mutants.map((m) => m.key).join("|");
  return createHash("sha256").update(keys).digest("hex").slice(0, 10);
}

export function deterministicClusters(
  file: string,
  mutants: readonly MutantRecord[],
  clusterSize = 3,
): MutantCluster[] {
  const clusters: MutantCluster[] = [];
  for (let i = 0; i < mutants.length; i += clusterSize) {
    const slice = mutants.slice(i, i + clusterSize);
    const batchHash = computeBatchHash(slice);
    const lines = slice
      .map(
        (m) =>
          `- [${m.lane}] line ${m.startLine}:${m.startCol} (${m.mutatorName}) -> \`${m.replacement}\` (key=${m.key.slice(0, 12)})`,
      )
      .join("\n");
    const brief = `Kill these ${slice.length} surviving mutants in ${file}:\n${lines}`;
    clusters.push({ file, batchHash, mutants: slice, brief });
  }
  return clusters;
}

export function parseTriageResponse(
  rawText: string,
  file: string,
  mutants: readonly MutantRecord[],
): readonly MutantCluster[] {
  const start = rawText.indexOf("[");
  const end = rawText.lastIndexOf("]");
  if (start === -1 || end <= start) {
    return deterministicClusters(file, mutants, 3);
  }

  const parsed = JSON.parse(rawText.slice(start, end + 1)) as Array<{
    indices?: number[];
    brief?: string;
  }>;
  const clusters: MutantCluster[] = [];
  for (const item of parsed) {
    const slice = (item.indices ?? [])
      .map((idx) => mutants[idx])
      .filter((m): m is MutantRecord => m !== undefined);
    if (slice.length > 0) {
      clusters.push({
        file,
        batchHash: computeBatchHash(slice),
        mutants: slice,
        brief: item.brief ?? `Kill ${slice.length} mutants in ${file}`,
      });
    }
  }
  return clusters.length > 0 ? clusters : deterministicClusters(file, mutants, 3);
}

export async function triageClusters(options: {
  readonly file: string;
  readonly mutants: readonly MutantRecord[];
  readonly offlineDrill: boolean;
  readonly model?: string;
}): Promise<readonly MutantCluster[]> {
  if (options.mutants.length === 0) return [];
  if (options.offlineDrill || !options.model) {
    return deterministicClusters(options.file, options.mutants, 3);
  }

  try {
    const runtime = new OmegaRuntime();
    const mutantSummary = options.mutants
      .slice(0, 20)
      .map((m) => `${m.startLine}:${m.startCol} ${m.mutatorName} -> ${m.replacement}`)
      .join("\n");

    const result = await runtime.run(
      {
        id: "mutant-triage",
        name: "Mutant Triage Agent",
        model: options.model,
        instructions:
          "Group surviving mutants by function/line proximity (2-4 per cluster) and write a concise 1-paragraph test brief per cluster. Return JSON array: [{indices: number[], brief: string}].",
      },
      {
        input: `File: ${options.file}\nMutants (0-indexed):\n${mutantSummary}`,
      },
    );

    return parseTriageResponse(JSON.stringify(result), options.file, options.mutants);
  } catch {
    return deterministicClusters(options.file, options.mutants, 3);
  }
}
