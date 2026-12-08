/**
 * Plugin System — extensible architecture for loading custom commands,
 * tools, and integrations into BashirWeb at runtime.
 */

import { ValidationError, RuntimeError } from '@dream_engine/core';
import { pathToFileURL } from 'node:url';

export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  author?: string;
  /** Commands this plugin provides. */
  commands?: string[];
  /** Hooks this plugin registers. */
  hooks?: string[];
}

export interface PluginContext {
  /** Register a command. */
  registerCommand: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => void;
  /** Register a hook. */
  registerHook: (name: string, handler: (...args: unknown[]) => Promise<unknown> | unknown) => void;
  /** Plugin metadata. */
  manifest: PluginManifest;
}

export interface Plugin {
  manifest: PluginManifest;
  setup: (ctx: PluginContext) => Promise<void> | void;
}

export interface PluginRegistry {
  /** Loads a plugin from a module path. */
  load: (pluginPath: string) => Promise<Plugin>;
  /** Registers a plugin. */
  register: (plugin: Plugin) => void;
  /** Lists loaded plugins. */
  list: () => PluginManifest[];
  /** Gets a plugin by name. */
  get: (name: string) => Plugin | undefined;
  /** Runs a hook. */
  runHook: (name: string, ...args: unknown[]) => Promise<unknown[]>;
  /** Runs a command. */
  runCommand: (name: string, ...args: unknown[]) => Promise<unknown>;
}

/**
 * Creates a plugin registry that manages plugin lifecycle.
 */
export function createPluginRegistry(): PluginRegistry {
  const plugins = new Map<string, Plugin>();
  const commands = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const hooks = new Map<string, Array<(...args: unknown[]) => Promise<unknown> | unknown>>();

  return {
    async load(pluginPath: string) {
      const url = pathToFileURL(pluginPath).href;
      const mod = await import(url);
      const plugin = (mod.default ?? mod) as Plugin;

      if (!plugin.manifest || !plugin.manifest.name) {
        throw new ValidationError(`Plugin at ${pluginPath} is missing a manifest`);
      }

      return plugin;
    },

    register(plugin: Plugin) {
      const { name } = plugin.manifest;
      if (plugins.has(name)) {
        throw new RuntimeError(`Plugin already registered: ${name}`);
      }
      plugins.set(name, plugin);

      const ctx: PluginContext = {
        manifest: plugin.manifest,
        registerCommand: (cmdName, handler) => {
          commands.set(`${name}:${cmdName}`, handler);
        },
        registerHook: (hookName, handler) => {
          const key = `${name}:${hookName}`;
          const arr = hooks.get(hookName) ?? [];
          arr.push(handler);
          hooks.set(hookName, arr);
        },
      };

      plugin.setup(ctx);
    },

    list() {
      return [...plugins.values()].map((p) => p.manifest);
    },

    get(name: string) {
      return plugins.get(name);
    },

    async runHook(name: string, ...args: unknown[]) {
      const handlers = hooks.get(name) ?? [];
      const results: unknown[] = [];
      for (const handler of handlers) {
        results.push(await handler(...args));
      }
      return results;
    },

    async runCommand(name: string, ...args: unknown[]) {
      const handler = commands.get(name);
      if (!handler) {
        throw new RuntimeError(`Command not found: ${name}`);
      }
      return handler(...args);
    },
  };
}

export { ValidationError, RuntimeError };
