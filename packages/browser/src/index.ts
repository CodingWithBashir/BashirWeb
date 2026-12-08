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

// Video recording pipeline — record, convert, trim, and stitch video clips.
export {
  recordVideo,
  VideoAnnotator,
  convertVideo,
  trimVideo,
  stitchVideos,
  type VideoRecordingOptions,
  type VideoRecordingResult,
  type VideoAnnotationEntry,
} from './video-pipeline.js';

// Video annotation & highlighting — timestamps, notes, and highlights on videos.
export {
  createAnnotation,
  summarizeAnnotations,
  mergeHighlightSegments,
  generateVideoSummary,
  type VideoAnnotation,
  type VideoAnnotationSet,
  type AnnotationSummary,
} from './video-annotation.js';

// Multi-video composition — combine clips with transitions and timelines.
export {
  createTimeline,
  addTransition,
  generateFfmpegCommand,
  createCompositionPlan,
  validateTimeline,
  type VideoClip,
  type TransitionType,
  type CompositionTimeline,
  type TransitionConfig,
  type CompositionPlan,
} from './video-composition.js';

// Device & environment simulation — geolocation, timezone, device profiles.
export {
  DEVICE_PROFILES,
  TIMEZONES,
  LOCALES,
  getDevice,
  listDevices,
  buildContextOptions,
  applyEnvironmentOverrides,
  type DeviceProfile,
  type EnvironmentOverrides,
} from './device-simulation.js';

// WebRTC & real-time testing — WebRTC connection and data channel testing.
export {
  testWebRTCConnection,
  testDataChannel,
  type WebRTCTestResult,
  type WebRTCOptions,
} from './webrtc-testing.js';

// Notification & permission testing — simulate and test browser permissions.
export {
  grantPermission,
  testNotification,
  testPermission,
  type PermissionType,
  type PermissionTestResult,
  type NotificationTestResult,
} from './notification-testing.js';

// Multi-tab orchestration — manage and coordinate multiple browser tabs.
export {
  TabOrchestrator,
  parallelAcrossTabs,
  type TabInfo,
  type TabOperationResult,
} from './multi-tab.js';

// OCR & image text extraction — extract text from screenshots and images.
export {
  extractTextFromImage,
  extractTextFromScreenshot,
  matchText,
  type OcrOptions,
  type OcrResult,
  type OcrWord,
} from './ocr.js';

// Structured data export — export page data in JSON, CSV, Markdown, HTML, YAML.
export {
  exportData,
  convertToFormat,
  type ExportFormat,
  type ExportOptions,
  type ExportResult,
} from './data-export.js';

// Content diffing — compare text/HTML content across navigations or versions.
export {
  diffContent,
  diffHtml,
  type ContentDiffResult,
  type DiffHunk,
} from './content-diff.js';

// Browser profile vault — manage persistent browser profiles with encryption.
export {
  ProfileVault,
  createProfileVault,
  type BrowserProfile,
  type ProfileVaultOptions,
} from './profile-vault.js';
