import { promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { RuntimeError } from '@dream_engine/core';
import { ToolRegistry, defineTool, type ToolContext } from '@dream_engine/agent';
import type { GateLike } from './permission.js';

/** Host dependencies for the filesystem tools. */
export interface FilesystemHost {
  gate: GateLike;
  cwd: string;
  maxReadBytes?: number;
  maxList?: number;
}

const DEFAULT_MAX_READ_BYTES = 256 * 1024;
const DEFAULT_MAX_LIST = 200;

/**
 * Resolves a path against the host cwd, normalises it, and resolves symlinks
 * for the deepest existing ancestor. This prevents symlink escapes: if a
 * parent directory is a symlink to outside the workspace, the resolved path
 * will reveal the real target and the boundary check will catch it.
 *
 * For a new file inside a symlinked directory, we resolve the existing parent
 * (which follows the symlink), then reconstruct the missing child path. This
 * means the boundary check operates on the real path, not the lexical one.
 */
async function resolvePath(host: FilesystemHost, p: string): Promise<string> {
  const abs = resolve(host.cwd, p);
  try {
    // Path exists — resolve all symlinks to the real path.
    return await fs.realpath(abs);
  } catch {
    // Path doesn't exist yet. Find the deepest existing ancestor, resolve
    // its symlinks, then reconstruct the missing portion lexically.
    const missing = [];
    let current = abs;
    // Walk up until we find an existing ancestor.
    while (true) {
      try {
        const real = await fs.realpath(current);
        // Reconstruct the full path: real ancestor + missing components.
        const rel = abs.slice(current.length);
        return join(real, rel);
      } catch {
        const parent = dirname(current);
        if (parent === current) {
          // Reached filesystem root — return the resolved path.
          return abs;
        }
        missing.unshift(current.slice(parent.length + 1));
        current = parent;
      }
    }
  }
}

/**
 * Creates the filesystem tools for Agent 2. Every operation is gated by the
 * {@link GateLike} permission gate before execution. Paths are resolved against the
 * host cwd; writes/deletes are confined to the configured roots unless the gate
 * grants unrestricted execution.
 */
export function createFilesystemTools(host: FilesystemHost): ToolRegistry {
  const maxRead = host.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  const maxList = host.maxList ?? DEFAULT_MAX_LIST;

  const registry = new ToolRegistry();

  registry.register(
    defineTool({
      name: 'computer_read_file',
      description: 'Read a file from the local filesystem. Returns the file contents (truncated to maxReadBytes).',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'File path (absolute or relative to cwd).' } },
        required: ['path'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { path: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkRead(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Read denied');
        try {
          const content = await fs.readFile(abs, 'utf8');
          return { data: { path: abs, content: content.slice(0, maxRead), truncated: content.length > maxRead } };
        } catch (error) {
          throw new RuntimeError(`Cannot read file: ${(error as Error).message}`, { details: { path: abs } });
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_write_file',
      description: 'Write content to a file on the local filesystem. Creates or overwrites the file.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path (absolute or relative to cwd).' },
          content: { type: 'string', description: 'Content to write.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      annotations: { destructiveHint: true },
      handler: async (args: { path: string; content: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkWrite(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Write denied');
        try {
          await fs.mkdir(dirname(abs), { recursive: true });
          await fs.writeFile(abs, args.content, 'utf8');
          return { data: { path: abs, bytesWritten: args.content.length } };
        } catch (error) {
          throw new RuntimeError(`Cannot write file: ${(error as Error).message}`, { details: { path: abs } });
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_list_dir',
      description: 'List the contents of a directory. Returns entries with type, size and modified time.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Directory path (default: cwd).' } },
        required: [],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { path?: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path ?? '.');
        const check = host.gate.checkRead(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Read denied');
        try {
          const entries = await fs.readdir(abs, { withFileTypes: true });
          const items = await Promise.all(
            entries.slice(0, maxList).map(async (e) => {
              const full = join(abs, e.name);
              let size = 0;
              let mtime = '';
              try {
                const stat = await fs.stat(full);
                size = stat.size;
                mtime = stat.mtime.toISOString();
              } catch { /* ignore */ }
              return { name: e.name, type: e.isDirectory() ? 'dir' : 'file', size, mtime };
            }),
          );
          return { data: { path: abs, entries: items, truncated: entries.length > maxList } };
        } catch (error) {
          throw new RuntimeError(`Cannot list directory: ${(error as Error).message}`, { details: { path: abs } });
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_move_file',
      description: 'Move or rename a file or directory on the local filesystem.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Source path.' },
          to: { type: 'string', description: 'Destination path.' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
      annotations: { destructiveHint: true },
      handler: async (args: { from: string; to: string }, _ctx: ToolContext) => {
        const fromAbs = await resolvePath(host, args.from);
        const toAbs = await resolvePath(host, args.to);
        // Check both source (read) and destination (write) permissions.
        const readCheck = host.gate.checkRead(fromAbs);
        if (!readCheck.allowed) throw new RuntimeError(readCheck.reason ?? 'Read denied');
        const check = host.gate.checkWrite(toAbs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Write denied');
        try {
          await fs.rename(fromAbs, toAbs);
          return { data: { from: fromAbs, to: toAbs } };
        } catch (error) {
          throw new RuntimeError(`Cannot move: ${(error as Error).message}`);
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_delete_file',
      description: 'Delete a file or directory (recursively) on the local filesystem.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to delete.' } },
        required: ['path'],
        additionalProperties: false,
      },
      annotations: { destructiveHint: true },
      handler: async (args: { path: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkWrite(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Write denied');
        try {
          await fs.rm(abs, { recursive: true, force: true });
          return { data: { path: abs, deleted: true } };
        } catch (error) {
          throw new RuntimeError(`Cannot delete: ${(error as Error).message}`);
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_exists',
      description: 'Check whether a path exists on the local filesystem.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to check.' } },
        required: ['path'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { path: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkRead(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Read denied');
        try {
          await fs.access(abs);
          return { data: { path: abs, exists: true } };
        } catch {
          return { data: { path: abs, exists: false } };
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_make_dir',
      description: 'Create a directory (recursively) on the local filesystem.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Directory path to create.' } },
        required: ['path'],
        additionalProperties: false,
      },
      annotations: { destructiveHint: true },
      handler: async (args: { path: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkWrite(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Write denied');
        try {
          await fs.mkdir(abs, { recursive: true });
          return { data: { path: abs, created: true } };
        } catch (error) {
          throw new RuntimeError(`Cannot create directory: ${(error as Error).message}`);
        }
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_file_info',
      description: 'Get metadata (size, type, modified time) for a file or directory.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to inspect.' } },
        required: ['path'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { path: string }, _ctx: ToolContext) => {
        const abs = await resolvePath(host, args.path);
        const check = host.gate.checkRead(abs);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Read denied');
        try {
          const stat = await fs.stat(abs);
          return {
            data: {
              path: abs,
              type: stat.isDirectory() ? 'dir' : 'file',
              size: stat.size,
              mtime: stat.mtime.toISOString(),
              isDirectory: stat.isDirectory(),
            },
          };
        } catch (error) {
          throw new RuntimeError(`Cannot get file info: ${(error as Error).message}`);
        }
      },
    }),
  );

  return registry;
}
