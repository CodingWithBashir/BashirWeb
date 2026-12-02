export * from './adapter/types.js';
export { PlaywrightEngineAdapter, portableFunction, playwrightCliPath } from './adapter/playwright.js';
export * from './types.js';
export { BashirBrowser, type NewContextOptions } from './browser.js';
export { BashirContext } from './context.js';
export {
  BashirPage,
  BashirFrame,
  type InteractionOptions,
  type DialogRecord,
  type DownloadRecord,
  type ScrollOptions,
  type WaitOptions,
  type ExtractPageOptions,
} from './page.js';
export { BrowserManager, type LaunchConfig } from './manager.js';
export { SessionManager, BrowserSession, type SessionInfo, type SessionStatus, type CreateSessionOptions } from './sessions.js';
export { NavigationManager, type NavigationPolicy, type NavigationResult, type HistoryEntry } from './navigation.js';
export { NetworkMonitor, type NetworkEntry, type NetworkSummary, type BlockRule } from './network.js';
export {
  VisualInspector,
  compareScreenshots,
  annotateScreenshot,
  decodePng,
  encodePng,
  type DecodedImage,
  type ScreenshotResult,
  type VisibleElement,
  type LayoutInspection,
  type LayoutRegion,
  type ScreenshotComparison,
  type Annotation,
  type VisionAdapter,
} from './visual.js';
export {
  SmartInteraction,
  type SmartElement,
  type SmartOptions,
  type FormField,
  type FormInfo,
  type PageInspection,
  type FillFormOptions,
  type FillFormResult,
} from './smart/smart.js';
export {
  parseTarget,
  rankCandidates,
  resolveCandidates,
  textMatchScore,
  describeCandidate,
  type Target,
  type TargetSpec,
  type SmartAction,
  type RankedCandidate,
  type Resolution,
} from './smart/ranking.js';
export {
  RecoveryEngine,
  LocatorMemory,
  fingerprintOf,
  fingerprintSimilarity,
  type ElementFingerprint,
  type RecoveryRecord,
  type RecoveryDecision,
} from './smart/recovery.js';
export type { ScannedElement, ScanResult } from './smart/dom-scan.js';
