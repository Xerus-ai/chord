export interface NumstatCounts {
  additions: number;
  deletions: number;
  /** Numstat prints "-" for a binary file; it counts no lines. */
  binary: boolean;
}

/** `git diff --numstat` output by path, in git's order. A path listed twice is summed. */
export function parseNumstat(stdout: string): Map<string, NumstatCounts> {
  const byPath = new Map<string, NumstatCounts>();
  for (const line of stdout.split('\n')) {
    const [added, removed, ...pathParts] = line.split('\t');
    const filePath = pathParts.join('\t');
    if (!filePath) continue;
    const binary = added === '-' || removed === '-';
    const earlier = byPath.get(filePath);
    byPath.set(filePath, {
      additions: (earlier?.additions ?? 0) + (binary ? 0 : Number(added)),
      deletions: (earlier?.deletions ?? 0) + (binary ? 0 : Number(removed)),
      binary: binary || (earlier?.binary ?? false),
    });
  }
  return byPath;
}
