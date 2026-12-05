import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { SecurityError } from '@dream_engine/core';

/** Returns true if `child` is inside (or equal to) `parent` after resolution. */
export function isPathInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..'));
}

/**
 * Resolves `untrusted` relative to `baseDir`, rejecting traversal (`..`), absolute paths,
 * NUL bytes and symlinks that escape the base directory.
 */
export function resolveSafePath(baseDir: string, untrusted: string): string {
  if (untrusted.includes('\0')) throw new SecurityError('Path contains a NUL byte');
  if (isAbsolute(untrusted) || /^[a-zA-Z]:[\\/]/.test(untrusted) || untrusted.startsWith('\\\\')) {
    throw new SecurityError('Absolute paths are not permitted', { details: { path: untrusted } });
  }
  const base = resolve(baseDir);
  const target = resolve(base, untrusted);
  if (!isPathInside(target, base)) throw new SecurityError('Path traversal detected', { details: { path: untrusted } });
  if (existsSync(target)) {
    const realBase = existsSync(base) ? realpathSync(base) : base;
    if (!isPathInside(realpathSync(target), realBase)) throw new SecurityError('Path escapes base directory via symlink', { details: { path: untrusted } });
  }
  return target;
}

/** Produces a safe file name for downloads: strips directories, control chars and reserved names. */
export function sanitizeFilename(name: string, fallback = 'download'): string {
  let out = basename(name.replace(/\\/g, '/'))
    // Control characters are intentionally matched so they can be stripped from filenames.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(out)) out = `_${out}`;
  if (!out) out = fallback;
  return out.length > 200 ? `${out.slice(0, 180)}${extname(out).slice(0, 20)}` : out;
}

/**
 * Validates a file selected for upload. The file must exist, be a regular file and be located
 * inside one of the allowed directories (resolved through symlinks).
 */
export function validateUploadPath(file: string, allowedDirs: string[]): string {
  if (!allowedDirs.length) {
    throw new SecurityError('File uploads are disabled: configure security.uploads.allowedDirs to permit upload directories');
  }
  if (file.includes('\0')) throw new SecurityError('Path contains a NUL byte');
  const abs = resolve(file);
  if (!existsSync(abs)) throw new SecurityError(`Upload file does not exist: ${basename(abs)}`);
  const real = realpathSync(abs);
  if (!statSync(real).isFile()) throw new SecurityError('Upload path is not a regular file');
  const ok = allowedDirs.some((dir) => existsSync(dir) && isPathInside(real, realpathSync(resolve(dir))));
  if (!ok) throw new SecurityError('Upload file is outside the allowed upload directories', { details: { file: basename(abs) } });
  return real;
}

export interface DownloadPolicy {
  enabled: boolean;
  maxBytes: number;
  blockedExtensions: string[];
}

/** Checks whether a download is acceptable under the policy. */
export function checkDownload(filename: string, size: number | null, policy: DownloadPolicy): { allowed: boolean; reason?: string } {
  if (!policy.enabled) return { allowed: false, reason: 'downloads are disabled' };
  const lower = filename.toLowerCase();
  const blocked = policy.blockedExtensions.find((ext) => lower.endsWith(ext.toLowerCase()));
  if (blocked) return { allowed: false, reason: `files with extension ${blocked} are blocked` };
  if (size !== null && size > policy.maxBytes) return { allowed: false, reason: `file exceeds maximum download size (${policy.maxBytes} bytes)` };
  return { allowed: true };
}

/** Real path of the deepest existing ancestor of `p`, with the missing tail re-appended. */
function realpathLoose(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  const real = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length ? resolve(real, ...tail) : real;
}

/**
 * Validates a caller-supplied output path (screenshot, PDF, trace, HAR, video, storage state,
 * download copy). With no `allowedDirs` every path is accepted (local default); otherwise the
 * resolved path, after following symlinks of existing ancestors, must lie inside one of
 * `allowedDirs` or `alwaysAllowed` (the data directory). Returns the absolute path.
 */
export function validateOutputPath(file: string, allowedDirs: string[], alwaysAllowed: string[] = []): string {
  if (typeof file !== 'string' || !file) throw new SecurityError('Output path must be a non-empty string');
  if (file.includes('\0')) throw new SecurityError('Path contains a NUL byte');
  const abs = resolve(file);
  if (!allowedDirs.length) return abs;
  const real = realpathLoose(abs);
  const ok = [...allowedDirs, ...alwaysAllowed].some((dir) => isPathInside(real, realpathLoose(dir)));
  if (!ok) throw new SecurityError('Output path is outside security.outputs.allowedDirs', { details: { file: basename(abs) } });
  return abs;
}
