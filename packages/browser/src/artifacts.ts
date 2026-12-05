import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { SecurityError, ValidationError, type BashirWebConfig, type EventBus } from '@dream_engine/core';
import { isPathInside, validateOutputPath } from '@dream_engine/security';

/** Kinds of files BashirWeb writes into the data directory. */
export type ArtifactKind = 'downloads' | 'screenshots' | 'traces' | 'har' | 'videos' | 'pdf' | 'coverage' | 'storage';

export const ARTIFACT_KINDS: readonly ArtifactKind[] = ['downloads', 'screenshots', 'traces', 'har', 'videos', 'pdf', 'coverage', 'storage'];

export interface ArtifactInfo {
  /** Stable id: `<kind>/<path relative to the kind directory>` (forward slashes). */
  id: string;
  kind: ArtifactKind;
  /** Absolute path on disk (local API only; the hosted server never returns paths). */
  path: string;
  name: string;
  bytes: number;
  createdAt: string;
  modifiedAt: string;
}

export interface ArtifactStats {
  files: number;
  bytes: number;
  byKind: Record<ArtifactKind, { files: number; bytes: number }>;
  limits: { maxAgeHours: number; maxTotalBytes: number; maxFiles: number };
}

export interface PruneResult {
  deleted: Array<{ id: string; bytes: number; reason: 'age' | 'quota' }>;
  freedBytes: number;
}

/** Files modified more recently than this are never pruned (they may still be being written). */
const MIN_PRUNE_AGE_MS = 60_000;

/**
 * Owns the artifact directories under `<dataDir>` (downloads, screenshots and `artifacts/<kind>`):
 * lists files, applies retention (`artifacts.maxAgeHours`) and quotas (`artifacts.maxTotalBytes`,
 * `artifacts.maxFiles`, oldest deleted first), and confines caller-supplied output paths to
 * `security.outputs.allowedDirs` (R4). The file system is the source of truth, so files written by
 * earlier runs are managed too. Files outside the data directory belong to the caller and are never
 * listed or deleted.
 */
export class ArtifactManager {
  private pruning: Promise<PruneResult> | null = null;

  constructor(
    private readonly config: BashirWebConfig,
    private readonly events?: EventBus,
    private readonly now: () => number = Date.now,
    /** Hosted mode: output paths must be inside the data directory regardless of config. */
    private readonly confineToDataDir = false,
  ) {}

  get root(): string {
    return resolve(this.config.runtime.dataDir);
  }

  /** Directory for a kind (created on demand). */
  dir(kind: ArtifactKind): string {
    if (!ARTIFACT_KINDS.includes(kind)) throw new ValidationError(`Unknown artifact kind "${String(kind)}"`);
    const d = kind === 'downloads' || kind === 'screenshots' ? join(this.root, kind) : join(this.root, 'artifacts', kind);
    mkdirSync(d, { recursive: true });
    return d;
  }

  /**
   * Validates a caller-supplied output path. Paths inside the data directory are always allowed;
   * with `security.outputs.allowedDirs` set, other paths must be inside one of them.
   */
  confine(path: string): string {
    const allowed = this.confineToDataDir ? [this.root] : this.config.security.outputs.allowedDirs;
    return validateOutputPath(path, allowed, [this.root]);
  }

  /** Lists managed artifacts, newest first. */
  list(filter: { kind?: ArtifactKind; limit?: number } = {}): ArtifactInfo[] {
    if (filter.kind !== undefined && !ARTIFACT_KINDS.includes(filter.kind)) throw new ValidationError(`Unknown artifact kind "${String(filter.kind)}"`);
    const kinds = filter.kind ? [filter.kind] : ARTIFACT_KINDS;
    const out: ArtifactInfo[] = [];
    for (const kind of kinds) out.push(...this.scan(kind));
    out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return filter.limit ? out.slice(0, filter.limit) : out;
  }

  get(id: string): ArtifactInfo | null {
    const { kind, path } = this.resolveId(id);
    if (!existsSync(path)) return null;
    return this.info(kind, path);
  }

  /** Deletes one artifact by id. Returns false when it did not exist. */
  delete(id: string): boolean {
    const { path } = this.resolveId(id);
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    this.events?.emit('artifact:deleted', { id, reason: 'manual' });
    return true;
  }

  stats(): ArtifactStats {
    const byKind = Object.fromEntries(ARTIFACT_KINDS.map((k) => [k, { files: 0, bytes: 0 }])) as ArtifactStats['byKind'];
    let files = 0;
    let bytes = 0;
    for (const a of this.list()) {
      byKind[a.kind].files++;
      byKind[a.kind].bytes += a.bytes;
      files++;
      bytes += a.bytes;
    }
    const { maxAgeHours, maxTotalBytes, maxFiles } = this.config.artifacts;
    return { files, bytes, byKind, limits: { maxAgeHours, maxTotalBytes, maxFiles } };
  }

  /**
   * Applies retention and quotas now: first deletes files older than `maxAgeHours`, then the oldest
   * files until the total fits `maxTotalBytes` and `maxFiles`. Files younger than a minute are kept.
   */
  prune(): Promise<PruneResult> {
    this.pruning ??= Promise.resolve()
      .then(() => this.pruneNow())
      .finally(() => (this.pruning = null));
    return this.pruning;
  }

  /** Called after BashirWeb wrote an artifact; enforces limits when any are configured. */
  async recorded(kind: ArtifactKind, path: string): Promise<void> {
    if (!isPathInside(resolve(path), this.root)) return;
    this.events?.emit('artifact:created', { kind, id: this.idFor(kind, resolve(path)) });
    const { maxAgeHours, maxTotalBytes, maxFiles } = this.config.artifacts;
    if (maxAgeHours || maxTotalBytes || maxFiles) await this.prune();
  }

  private pruneNow(): PruneResult {
    const { maxAgeHours, maxTotalBytes, maxFiles } = this.config.artifacts;
    const result: PruneResult = { deleted: [], freedBytes: 0 };
    const now = this.now();
    const remove = (a: ArtifactInfo, reason: 'age' | 'quota') => {
      rmSync(a.path, { force: true });
      result.deleted.push({ id: a.id, bytes: a.bytes, reason });
      result.freedBytes += a.bytes;
      this.events?.emit('artifact:deleted', { id: a.id, reason });
    };
    const prunable = (a: ArtifactInfo) => now - Date.parse(a.modifiedAt) >= MIN_PRUNE_AGE_MS;
    let all = this.list(); // newest first
    if (maxAgeHours > 0) {
      const cutoff = now - maxAgeHours * 3_600_000;
      for (const a of all) if (Date.parse(a.modifiedAt) < cutoff && prunable(a)) remove(a, 'age');
      const gone = new Set(result.deleted.map((d) => d.id));
      all = all.filter((a) => !gone.has(a.id));
    }
    let total = all.reduce((n, a) => n + a.bytes, 0);
    let count = all.length;
    for (let i = all.length - 1; i >= 0; i--) {
      const over = (maxTotalBytes > 0 && total > maxTotalBytes) || (maxFiles > 0 && count > maxFiles);
      if (!over) break;
      const a = all[i]!;
      if (!prunable(a)) continue;
      remove(a, 'quota');
      total -= a.bytes;
      count--;
    }
    return result;
  }

  private scan(kind: ArtifactKind): ArtifactInfo[] {
    const base = kind === 'downloads' || kind === 'screenshots' ? join(this.root, kind) : join(this.root, 'artifacts', kind);
    if (!existsSync(base)) return [];
    const out: ArtifactInfo[] = [];
    const walk = (dir: string, depth: number) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue; // never follow links out of the data directory
        if (entry.isDirectory() && depth < 4) walk(p, depth + 1);
        else if (entry.isFile()) out.push(this.info(kind, p));
      }
    };
    walk(base, 0);
    return out;
  }

  private info(kind: ArtifactKind, path: string): ArtifactInfo {
    const st = statSync(path);
    return {
      id: this.idFor(kind, path),
      kind,
      path,
      name: path.split(sep).pop() ?? path,
      bytes: st.size,
      createdAt: new Date(st.birthtimeMs || st.ctimeMs).toISOString(),
      modifiedAt: new Date(st.mtimeMs).toISOString(),
    };
  }

  private idFor(kind: ArtifactKind, path: string): string {
    return `${kind}/${relative(this.dir(kind), path).split(sep).join('/')}`;
  }

  private resolveId(id: string): { kind: ArtifactKind; path: string } {
    if (typeof id !== 'string') throw new ValidationError('Artifact id must be a string');
    const slash = id.indexOf('/');
    const kind = id.slice(0, slash) as ArtifactKind;
    const rest = id.slice(slash + 1);
    if (slash <= 0 || !ARTIFACT_KINDS.includes(kind) || !rest) throw new ValidationError(`Invalid artifact id "${id}"`);
    const base = this.dir(kind);
    const path = resolve(base, rest);
    if (!isPathInside(path, base) || path === base) throw new SecurityError('Artifact id escapes its directory', { details: { id } });
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink()) throw new SecurityError('Artifact id refers to a symlink', { details: { id } });
      if (!st.isFile()) throw new ValidationError(`Artifact id "${id}" is not a file`);
    }
    return { kind, path };
  }
}

/** Services subset the helpers need (avoids a dependency on the full BrowserServices type). */
interface ArtifactServices {
  config: BashirWebConfig;
  hosted?: boolean;
  artifacts?: ArtifactManager;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}

/** Validates a caller-supplied output path against `security.outputs.allowedDirs` (the data directory is always allowed). */
export function confineOutput(services: ArtifactServices, path: string): string {
  if (services.artifacts) return services.artifacts.confine(path);
  const dataDir = services.config.runtime.dataDir;
  return validateOutputPath(path, services.hosted ? [dataDir] : services.config.security.outputs.allowedDirs, [dataDir]);
}

/** Tells the artifact manager a file was written (applies retention/quota limits in the background). */
export function noteArtifact(services: ArtifactServices, kind: ArtifactKind, path: string | null | undefined): void {
  if (!path || !services.artifacts) return;
  services.artifacts.recorded(kind, path).catch((error: unknown) => services.logger?.warn('artifact pruning failed', { error: (error as Error)?.message }));
}
