/**
 * Browser Profile Vault — manage multiple persistent browser profiles
 * (cookies, storage, extensions) with encryption.
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ValidationError } from '@dream_engine/core';

export interface BrowserProfile {
  id: string;
  name: string;
  /** Encrypted storage state (cookies, localStorage). */
  storageState: string;
  /** Extensions loaded. */
  extensions: string[];
  /** User agent override. */
  userAgent?: string;
  /** Viewport. */
  viewport?: { width: number; height: number };
  createdAt: string;
  updatedAt: string;
}

export interface ProfileVaultOptions {
  /** Data directory for storing profiles. */
  dataDir: string;
  /** Encryption key. Default a generated key. */
  encryptionKey?: string;
}

export class ProfileVault {
  private profiles = new Map<string, BrowserProfile>();
  private storePath: string;
  private key: Buffer;

  constructor(options: ProfileVaultOptions) {
    this.storePath = join(options.dataDir, 'profiles.json');
    this.key = options.encryptionKey
      ? Buffer.from(options.encryptionKey.padEnd(32, '0').slice(0, 32))
      : randomBytes(32);
    this.load();
  }

  /** Creates a new profile. */
  create(name: string, storageState: string, options: { userAgent?: string; viewport?: { width: number; height: number }; extensions?: string[] } = {}): BrowserProfile {
    const id = `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    const profile: BrowserProfile = {
      id,
      name,
      storageState: this.encrypt(storageState),
      extensions: options.extensions ?? [],
      userAgent: options.userAgent,
      viewport: options.viewport,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.set(id, profile);
    this.save();
    return profile;
  }

  /** Gets a profile by ID. */
  get(id: string): BrowserProfile | undefined {
    const profile = this.profiles.get(id);
    if (profile) {
      // Return a decrypted copy
      return { ...profile, storageState: this.decrypt(profile.storageState) };
    }
    return undefined;
  }

  /** Lists all profiles. */
  list(): Array<{ id: string; name: string; createdAt: string; updatedAt: string }> {
    return [...this.profiles.values()].map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
  }

  /** Updates a profile's storage state. */
  update(id: string, storageState: string): boolean {
    const profile = this.profiles.get(id);
    if (!profile) return false;
    profile.storageState = this.encrypt(storageState);
    profile.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  /** Deletes a profile. */
  delete(id: string): boolean {
    return this.profiles.delete(id);
  }

  private encrypt(data: string): string {
    const cipher = createCipheriv('aes-256-cbc', this.key, Buffer.alloc(16, 0));
    return cipher.update(data, 'utf8', 'base64') + cipher.final('base64');
  }

  private decrypt(data: string): string {
    try {
      const decipher = createDecipheriv('aes-256-cbc', this.key, Buffer.alloc(16, 0));
      return decipher.update(data, 'base64', 'utf8') + decipher.final('utf8');
    } catch {
      return data; // Fallback to plaintext
    }
  }

  private load(): void {
    if (!existsSync(this.storePath)) return;
    try {
      const data = JSON.parse(readFileSync(this.storePath, 'utf8')) as BrowserProfile[];
      for (const profile of data) {
        this.profiles.set(profile.id, profile);
      }
    } catch {
      // Corrupt store
    }
  }

  private save(): void {
    mkdirSync(join(this.storePath, '..'), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify([...this.profiles.values()], null, 2));
  }
}

export function createProfileVault(options: ProfileVaultOptions): ProfileVault {
  if (!options.dataDir) throw new ValidationError('dataDir is required');
  return new ProfileVault(options);
}

export { ValidationError };
