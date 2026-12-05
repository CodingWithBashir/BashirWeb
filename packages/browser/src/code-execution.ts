import { SecurityError, type BashirWebConfig } from '@dream_engine/core';

/**
 * Gate for APIs that run caller-supplied code in the page (evaluate, init scripts, exposed functions,
 * script tags, waitForFunction). They are local-API only in every case (the hosted server never
 * offers them); `security.codeExecution: false` disables them locally too, e.g. when BashirWeb is
 * embedded in an agent host that must not run model-written scripts.
 */
export function assertCodeExecution(services: { config: BashirWebConfig; hosted?: boolean }, api: string): void {
  if (services.hosted) throw new SecurityError(`${api} is not available in the hosted server`, { details: { api } });
  if (services.config.security.codeExecution === false) {
    throw new SecurityError(`${api} is disabled: security.codeExecution is false`, { details: { api } });
  }
}
