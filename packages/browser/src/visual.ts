import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PNG } from 'pngjs';
import { ValidationError, redactUrl } from '@dream_engine/core';
import type { BoundingBox, PageAdapter, ScreenshotOptions } from './adapter/types.js';
import { scanDocument } from './smart/dom-scan.js';

export interface ScreenshotCaptureOptions {
  fullPage?: boolean;
  /** Capture only this element. */
  selector?: string;
  clip?: BoundingBox;
  type?: 'png' | 'jpeg';
  quality?: number;
  path?: string;
  /** Selectors of elements to paint over (e.g. timestamps, avatars) before capture. */
  mask?: string[];
  maskColor?: string;
  caret?: 'hide' | 'initial';
  /** `css` captures one pixel per CSS pixel regardless of the device scale factor. */
  scale?: 'css' | 'device';
  /** Extra CSS applied only while capturing. */
  style?: string;
  omitBackground?: boolean;
  animations?: 'disabled' | 'allow';
}

export interface ScreenshotResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  /** Image size in pixels. */
  width: number;
  height: number;
  /** CSS-pixel area captured. */
  cssWidth: number;
  cssHeight: number;
  devicePixelRatio: number;
  fullPage: boolean;
  /** Page coordinates (CSS px) of the image's top-left corner. */
  origin: { x: number; y: number };
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  url: string;
  capturedAt: string;
  path?: string;
}

export interface VisibleElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  interactive: boolean;
  /** Box relative to the document (CSS px). */
  pageBox: BoundingBox;
  /** Box relative to the current viewport (CSS px). */
  viewportBox: BoundingBox;
  /** Box in pixels of a viewport screenshot taken at the current scroll position (CSS px × devicePixelRatio). */
  screenshotBox: BoundingBox;
  /** True when another element covers the element's centre point. */
  occluded: boolean;
}

export interface LayoutRegion {
  role: string;
  name: string;
  tag: string;
  box: BoundingBox;
  aboveFold: boolean;
}

export interface LayoutInspection {
  url: string;
  viewport: { width: number; height: number };
  document: { width: number; height: number };
  scroll: { x: number; y: number };
  devicePixelRatio: number;
  regions: LayoutRegion[];
  horizontalOverflow: boolean;
  foldY: number;
  scrollDepthScreens: number;
  fixedElements: Array<{ tag: string; name: string; box: BoundingBox }>;
}

export interface ScreenshotComparison {
  width: number;
  height: number;
  sizeMismatch: boolean;
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
  identical: boolean;
  changedRegion: BoundingBox | null;
  diffImage: Buffer;
}

export interface Annotation {
  box: BoundingBox;
  color?: [number, number, number];
  thickness?: number;
}

/** Optional plug-in for local computer-vision models (not required for any core feature). */
export interface VisionAdapter {
  readonly name: string;
  analyze(image: Buffer, prompt?: string): Promise<{ description: string; regions?: Array<{ label: string; box: BoundingBox; confidence: number }> }>;
}

function scale(box: BoundingBox, f: number): BoundingBox {
  return { x: Math.round(box.x * f), y: Math.round(box.y * f), width: Math.round(box.width * f), height: Math.round(box.height * f) };
}

/** A decoded image: RGBA pixels, row-major, 4 bytes per pixel. */
export interface DecodedImage {
  width: number;
  height: number;
  data: Buffer;
}

function readPng(buffer: Buffer): PNG {
  try {
    return PNG.sync.read(buffer);
  } catch (error) {
    throw new ValidationError(`Invalid PNG image: ${(error as Error).message}`);
  }
}

/** Decodes a PNG buffer into RGBA pixels. */
export function decodePng(buffer: Buffer): DecodedImage {
  const png = readPng(buffer);
  return { width: png.width, height: png.height, data: png.data };
}

/** Encodes raw RGBA pixels (row-major, 4 bytes per pixel) as a PNG buffer. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new ValidationError(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`);
  const img = new PNG({ width, height });
  img.data.set(rgba);
  return PNG.sync.write(img);
}

/** Pixel-compares two PNG screenshots. `threshold` is the per-channel tolerance in [0,1]. */
export function compareScreenshots(a: Buffer, b: Buffer, options: { threshold?: number } = {}): ScreenshotComparison {
  const imgA = decodePng(a);
  const imgB = decodePng(b);
  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);
  const tol = Math.round((options.threshold ?? 0.1) * 255);
  const diff = new PNG({ width, height });
  let diffPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const inA = x < imgA.width && y < imgA.height;
      const inB = x < imgB.width && y < imgB.height;
      let different = inA !== inB;
      let gray = 255;
      if (inA && inB) {
        const ia = (y * imgA.width + x) * 4;
        const ib = (y * imgB.width + x) * 4;
        const dr = Math.abs(imgA.data[ia]! - imgB.data[ib]!);
        const dg = Math.abs(imgA.data[ia + 1]! - imgB.data[ib + 1]!);
        const db = Math.abs(imgA.data[ia + 2]! - imgB.data[ib + 2]!);
        const da = Math.abs(imgA.data[ia + 3]! - imgB.data[ib + 3]!);
        different = dr > tol || dg > tol || db > tol || da > tol;
        gray = Math.round(0.3 * imgA.data[ia]! + 0.59 * imgA.data[ia + 1]! + 0.11 * imgA.data[ia + 2]!);
      }
      if (different) {
        diffPixels++;
        diff.data[o] = 255;
        diff.data[o + 1] = 0;
        diff.data[o + 2] = 0;
        diff.data[o + 3] = 255;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      } else {
        const faded = Math.round(255 - (255 - gray) * 0.2);
        diff.data[o] = faded;
        diff.data[o + 1] = faded;
        diff.data[o + 2] = faded;
        diff.data[o + 3] = 255;
      }
    }
  }
  const total = width * height;
  return {
    width,
    height,
    sizeMismatch: imgA.width !== imgB.width || imgA.height !== imgB.height,
    diffPixels,
    totalPixels: total,
    diffRatio: total ? diffPixels / total : 0,
    identical: diffPixels === 0,
    changedRegion: maxX >= 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    diffImage: PNG.sync.write(diff),
  };
}

/** Draws rectangles onto a PNG (boxes are in image pixels). */
export function annotateScreenshot(image: Buffer, annotations: Annotation[]): Buffer {
  const png = readPng(image);
  for (const a of annotations) {
    const [r, g, b] = a.color ?? [255, 0, 80];
    const t = Math.max(1, a.thickness ?? 2);
    const x0 = Math.max(0, Math.floor(a.box.x));
    const y0 = Math.max(0, Math.floor(a.box.y));
    const x1 = Math.min(png.width - 1, Math.ceil(a.box.x + a.box.width));
    const y1 = Math.min(png.height - 1, Math.ceil(a.box.y + a.box.height));
    const paint = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
      const o = (y * png.width + x) * 4;
      png.data[o] = r;
      png.data[o + 1] = g;
      png.data[o + 2] = b;
      png.data[o + 3] = 255;
    };
    for (let k = 0; k < t; k++) {
      for (let x = x0; x <= x1; x++) {
        paint(x, y0 + k);
        paint(x, y1 - k);
      }
      for (let y = y0; y <= y1; y++) {
        paint(x0 + k, y);
        paint(x1 - k, y);
      }
    }
  }
  return PNG.sync.write(png);
}

interface Metrics {
  vw: number;
  vh: number;
  sx: number;
  sy: number;
  dpr: number;
  dw: number;
  dh: number;
}

/**
 * Visual perception built on DOM geometry + screenshots. Works without any vision model;
 * an optional VisionAdapter can be plugged in for local CV models.
 */
export class VisualInspector {
  vision: VisionAdapter | null = null;

  constructor(
    private readonly page: PageAdapter,
    /** Validates and records screenshot output paths (artifact confinement). */
    private readonly outputs?: { confine(path: string): string; note(path: string): void },
  ) {}

  private metrics(): Promise<Metrics> {
    return this.page.evaluate(
      () => ({
        vw: window.innerWidth,
        vh: window.innerHeight,
        sx: window.scrollX,
        sy: window.scrollY,
        dpr: window.devicePixelRatio,
        dw: document.documentElement.scrollWidth,
        dh: document.documentElement.scrollHeight,
      }),
      null,
    );
  }

  /** Captures a screenshot with the geometry needed to map coordinates. */
  async screenshot(options: ScreenshotCaptureOptions = {}): Promise<ScreenshotResult> {
    const m = await this.metrics();
    if (options.scale === 'css') m.dpr = 1;
    const type = options.type ?? 'png';
    const extra: Omit<ScreenshotOptions, 'fullPage' | 'clip' | 'type'> = {};
    if (options.mask?.length) extra.mask = options.mask.map((sel) => this.page.locator(sel));
    if (options.maskColor) extra.maskColor = options.maskColor;
    if (options.caret) extra.caret = options.caret;
    if (options.scale) extra.scale = options.scale;
    if (options.style) extra.style = options.style;
    if (options.omitBackground) extra.omitBackground = true;
    if (options.animations) extra.animations = options.animations;
    if (type === 'jpeg' && options.quality) extra.quality = options.quality;
    let buffer: Buffer;
    let origin = { x: m.sx, y: m.sy };
    let cssWidth = m.vw;
    let cssHeight = m.vh;
    if (options.selector) {
      const loc = this.page.locator(options.selector);
      const box = await loc.boundingBox();
      if (!box) throw new ValidationError(`Element "${options.selector}" is not visible`);
      buffer = await loc.screenshot({ ...extra, type });
      const after = await this.metrics();
      origin = { x: box.x + after.sx, y: box.y + after.sy };
      cssWidth = box.width;
      cssHeight = box.height;
    } else {
      const shotOpts: ScreenshotOptions = { ...extra, type, fullPage: options.fullPage ?? false };
      if (options.clip) shotOpts.clip = options.clip;
      buffer = await this.page.screenshot(shotOpts);
      if (options.fullPage) {
        origin = { x: 0, y: 0 };
        cssWidth = m.dw;
        cssHeight = m.dh;
      } else if (options.clip) {
        origin = { x: options.clip.x + m.sx, y: options.clip.y + m.sy };
        cssWidth = options.clip.width;
        cssHeight = options.clip.height;
      }
    }
    let width = Math.round(cssWidth * m.dpr);
    let height = Math.round(cssHeight * m.dpr);
    if (type === 'png') {
      const png = decodePng(buffer);
      width = png.width;
      height = png.height;
    }
    const result: ScreenshotResult = {
      buffer,
      mimeType: type === 'png' ? 'image/png' : 'image/jpeg',
      width,
      height,
      cssWidth,
      cssHeight,
      devicePixelRatio: m.dpr,
      fullPage: options.fullPage ?? false,
      origin,
      viewport: { width: m.vw, height: m.vh },
      scroll: { x: m.sx, y: m.sy },
      url: redactUrl(this.page.url()),
      capturedAt: new Date().toISOString(),
    };
    if (options.path) {
      const out = this.outputs ? this.outputs.confine(options.path) : options.path;
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, buffer);
      result.path = out;
      this.outputs?.note(out);
    }
    return result;
  }

  /** Lists elements currently visible in the viewport with viewport and screenshot coordinates. */
  async getVisibleElements(options: { interactiveOnly?: boolean; limit?: number } = {}): Promise<VisibleElement[]> {
    const scan = await this.page.evaluate(scanDocument, {
      scanId: `v${Date.now().toString(36)}`,
      includeHidden: false,
      includeNonInteractive: !options.interactiveOnly,
      near: null,
      maxElements: 3000,
      only: null,
    });
    const { scrollX, scrollY, devicePixelRatio: dpr, width: vw, height: vh } = scan.viewport;
    const inView = scan.elements.filter((e) => {
      const x = e.bbox.x - scrollX;
      const y = e.bbox.y - scrollY;
      return e.visible && x + e.bbox.width > 0 && y + e.bbox.height > 0 && x < vw && y < vh;
    });
    const occlusion = await this.page.evaluate(
      (refs: string[]) => {
        return refs.map((ref) => {
          const el = document.querySelector(`[data-bw-ref="${ref}"]`);
          if (!el) return true;
          const r = el.getBoundingClientRect();
          const cx = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
          const cy = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
          const top = document.elementFromPoint(cx, cy);
          return !(top && (top === el || el.contains(top) || top.contains(el) || (top as HTMLLabelElement).control === el));
        });
      },
      inView.map((e) => e.ref),
    );
    const out = inView.map((e, i): VisibleElement => {
      const viewportBox = { x: e.bbox.x - scrollX, y: e.bbox.y - scrollY, width: e.bbox.width, height: e.bbox.height };
      return {
        ref: e.ref,
        role: e.role,
        name: e.name,
        tag: e.tag,
        interactive: e.interactive,
        pageBox: e.bbox,
        viewportBox,
        screenshotBox: scale(viewportBox, dpr),
        occluded: occlusion[i] ?? false,
      };
    });
    return options.limit ? out.slice(0, options.limit) : out;
  }

  /** Bounding box of a selector in viewport, page and screenshot coordinates. */
  async getBoundingBox(selector: string): Promise<{ viewport: BoundingBox; page: BoundingBox; screenshot: BoundingBox } | null> {
    const box = await this.page.locator(selector).boundingBox();
    if (!box) return null;
    const m = await this.metrics();
    return { viewport: box, page: { ...box, x: box.x + m.sx, y: box.y + m.sy }, screenshot: scale(box, m.dpr) };
  }

  /** Inspects page layout: landmark regions, fold position, overflow and fixed elements. */
  async inspectLayout(): Promise<LayoutInspection> {
    const data = await this.page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
      const sel =
        'header, nav, main, aside, footer, section, article, form, dialog, [role="banner"], [role="navigation"], [role="main"], [role="complementary"], [role="contentinfo"], [role="search"], [role="dialog"], [role="region"]';
      const roleOf = (el: Element) => {
        const r = el.getAttribute('role');
        if (r) return r;
        const map: Record<string, string> = {
          header: 'banner',
          nav: 'navigation',
          main: 'main',
          aside: 'complementary',
          footer: 'contentinfo',
          section: 'region',
          article: 'article',
          form: 'form',
          dialog: 'dialog',
        };
        return map[el.tagName.toLowerCase()] ?? el.tagName.toLowerCase();
      };
      const regions = Array.from(document.querySelectorAll(sel))
        .map((el) => {
          const r = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            role: roleOf(el),
            tag: el.tagName.toLowerCase(),
            name: clean(el.getAttribute('aria-label')) || clean(el.querySelector('h1, h2, h3')?.textContent).slice(0, 80),
            box: { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height },
            visible: r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
          };
        })
        .filter((r) => r.visible);
      const fixed = Array.from(document.querySelectorAll('body *'))
        .filter((el) => {
          const p = getComputedStyle(el).position;
          return p === 'fixed' || p === 'sticky';
        })
        .slice(0, 20)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            name: clean(el.getAttribute('aria-label') ?? (el as HTMLElement).innerText).slice(0, 60),
            box: { x: r.x, y: r.y, width: r.width, height: r.height },
          };
        });
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        sx: window.scrollX,
        sy: window.scrollY,
        dpr: window.devicePixelRatio,
        dw: document.documentElement.scrollWidth,
        dh: document.documentElement.scrollHeight,
        regions,
        fixed,
      };
    }, null);
    return {
      url: redactUrl(this.page.url()),
      viewport: { width: data.vw, height: data.vh },
      document: { width: data.dw, height: data.dh },
      scroll: { x: data.sx, y: data.sy },
      devicePixelRatio: data.dpr,
      regions: data.regions.map((r) => ({ role: r.role, name: r.name, tag: r.tag, box: r.box, aboveFold: r.box.y < data.vh })),
      horizontalOverflow: data.dw > data.vw + 1,
      foldY: data.vh,
      scrollDepthScreens: Math.round((data.dh / data.vh) * 100) / 100,
      fixedElements: data.fixed,
    };
  }

  /** Compares two screenshots (see `compareScreenshots`). */
  compareScreenshots(a: Buffer | ScreenshotResult, b: Buffer | ScreenshotResult, options: { threshold?: number } = {}): ScreenshotComparison {
    return compareScreenshots(Buffer.isBuffer(a) ? a : a.buffer, Buffer.isBuffer(b) ? b : b.buffer, options);
  }

  /** Takes a viewport screenshot and outlines the visible interactive elements. */
  async annotatedScreenshot(options: { interactiveOnly?: boolean } = {}): Promise<{ screenshot: ScreenshotResult; elements: VisibleElement[] }> {
    const elements = await this.getVisibleElements({ interactiveOnly: options.interactiveOnly ?? true });
    const shot = await this.screenshot();
    shot.buffer = annotateScreenshot(
      shot.buffer,
      elements.map((e) => ({ box: e.screenshotBox })),
    );
    return { screenshot: shot, elements };
  }

  /** Runs the optional vision adapter on a screenshot. Throws if no adapter is configured. */
  async analyze(prompt?: string): Promise<Awaited<ReturnType<VisionAdapter['analyze']>>> {
    if (!this.vision) throw new ValidationError('No vision adapter configured. Visual analysis via models is optional; DOM-based inspection works without it.');
    const shot = await this.screenshot();
    return this.vision.analyze(shot.buffer, prompt);
  }
}
