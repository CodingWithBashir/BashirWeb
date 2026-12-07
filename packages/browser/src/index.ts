export * from './adapter/types.js';
export { PlaywrightEngineAdapter, portableFunction, playwrightCliPath } from './adapter/playwright.js';
export * from './types.js';
export { BashirBrowser, type NewContextOptions } from './browser.js';
export { BashirContext, ContextTracing, ContextHar, type TracingOptions, type ContextEvents } from './context.js';
export { ArtifactManager, ARTIFACT_KINDS, confineOutput, type ArtifactKind, type ArtifactInfo, type ArtifactStats, type PruneResult } from './artifacts.js';
export { assertCodeExecution } from './code-execution.js';
export { ApiRequest, parseSetCookie, type ApiRequestOptions, type ApiResponse, type ApiCookieJar, type ParsedSetCookie } from './api-request.js';
export {
  BashirLocator,
  BashirFrameLocator,
  toLocatorError,
  type LocatorFilterOptions,
  type LocatorActionOptions,
  type LocatorHost,
  type LocatorScope,
} from './locator.js';
export { TypedEmitter, type DialogEvent, type PageEventMap } from './events.js';
export * from './selectors.js';
export {
  BashirPage,
  BashirFrame,
  type InteractionOptions,
  type DialogRecord,
  type DownloadRecord,
  type ScrollOptions,
  type WaitOptions,
  type ExtractPageOptions,
  type PdfResult,
  type QueryOptions,
  type PageEvents,
} from './page.js';
export { loginTo, type LoginOptions, type LoginResult, type CaptchaChallenge, type CaptchaKind } from './login.js';
export { BrowserManager, cleanupStaleProfileLocks, type LaunchConfig } from './manager.js';
export {
  parseTrace,
  readZip,
  readFrameImage,
  type TraceModel,
  type TraceAction,
  type TraceFrame,
  type TraceLog,
  type TraceSnapshot,
  type TraceNetworkEvent,
} from './trace-parser.js';
export { SessionManager, BrowserSession, type SessionInfo, type SessionStatus, type CreateSessionOptions } from './sessions.js';
export { NavigationManager, type NavigationPolicy, type NavigationResult, type HistoryEntry } from './navigation.js';
export {
  NetworkMonitor,
  MockRegistry,
  type MockFetchOptions,
  type MockFetchResponse,
  type MockFetcher,
  urlMatches,
  type NetworkEntry,
  type NetworkSummary,
  type BlockRule,
  type UrlMatch,
  type MockResponse,
  type MockedRequest,
  type MockAction,
  type MockHandler,
  type WebSocketEntry,
  type CapturedResponse,
} from './network.js';
export {
  VisualInspector,
  compareScreenshots,
  annotateScreenshot,
  decodePng,
  encodePng,
  type DecodedImage,
  type ScreenshotResult,
  type ScreenshotCaptureOptions,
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

// Codegen — record browser interactions and generate test code.
export { CodegenGenerator, createCodegen, type RecordedAction, type CodegenActionType, type CodegenOptions } from './codegen.js';

// Visual diff — pixel-by-pixel screenshot comparison for visual regression testing.
export {
  diffScreenshots,
  saveBaseline,
  loadBaseline,
  visualRegression,
  type VisualDiffOptions,
  type VisualDiffResult,
} from './visual-diff.js';

// Accessibility audit — WCAG 2.1 A/AA conformance checks.
export {
  auditAccessibility,
  quickA11yCheck,
  type A11yReport,
  type A11yIssue,
  type A11ySeverity,
  type A11yRuleId,
} from './accessibility.js';

// Performance profiling — Core Web Vitals collection and scoring.
export {
  collectPerformance,
  profilePerformance,
  type PerformanceReport,
  type PerformanceMetric,
} from './performance.js';

// Screen recording — capture webm video of the page during automation.
export {
  startScreencast,
  screencastUntil,
  type ScreencastHandle,
  type ScreencastOptions,
} from './screencast.js';
