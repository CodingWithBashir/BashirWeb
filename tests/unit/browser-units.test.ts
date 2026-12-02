import { describe, expect, it } from 'vitest';
import {
  annotateScreenshot,
  portableFunction,
  compareScreenshots,
  decodePng,
  encodePng,
  parseTarget,
  resolveCandidates,
  textMatchScore,
  type RankedCandidate,
} from '@bashirweb/browser';

function png(w: number, h: number, fill: (x: number, y: number) => [number, number, number]): Buffer {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b] = fill(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  return encodePng(w, h, data);
}

describe('target parsing and text matching', () => {
  it('extracts role hints and quoted names', () => {
    expect(parseTarget('Sign in button')).toEqual({ text: 'Sign in', role: 'button' });
    expect(parseTarget('the "Next" link')).toEqual({ text: 'Next', role: 'link' });
    expect(parseTarget('button: Save')).toEqual({ text: 'Save', role: 'button' });
    expect(parseTarget('Email address')).toEqual({ text: 'Email address' });
  });
  it('scores exact matches above partial ones', () => {
    expect(textMatchScore('sign in', 'Sign in')).toBe(1);
    expect(textMatchScore('sign in', 'Sign in with Google')).toBeLessThan(1);
    expect(textMatchScore('sign in', 'Sign in with Google')).toBeGreaterThan(textMatchScore('sign in', 'Register'));
    expect(textMatchScore('sign in', 'Sign in with Google', true)).toBe(0);
  });
  it('never picks randomly between ties', () => {
    const c = (score: number, visible = true) => ({ score, element: { visible, enabled: true }, reasons: [] }) as unknown as RankedCandidate;
    expect(resolveCandidates({ text: 'Delete' }, [c(0.9), c(0.9)]).status).toBe('ambiguous');
    expect(resolveCandidates({ text: 'Delete', index: 1 }, [c(0.9), c(0.9)]).status).toBe('resolved');
    expect(resolveCandidates({ text: 'Delete' }, [c(0.9), c(0.9, false)]).status).toBe('resolved');
    expect(resolveCandidates({ text: 'Delete' }, [c(0.95), c(0.5)]).status).toBe('resolved');
    expect(resolveCandidates({ text: 'Delete' }, []).status).toBe('not-found');
  });
});

describe('screenshot comparison and annotation', () => {
  it('detects identical and differing images with a diff region', () => {
    const a = png(20, 10, () => [255, 255, 255]);
    const b = png(20, 10, (x, y) => (x >= 5 && x < 8 && y >= 2 && y < 4 ? [0, 0, 0] : [255, 255, 255]));
    expect(compareScreenshots(a, a).identical).toBe(true);
    const d = compareScreenshots(a, b);
    expect(d.identical).toBe(false);
    expect(d.diffPixels).toBe(6);
  });
  it('draws annotation boxes onto a real PNG', () => {
    const base = png(40, 40, () => [255, 255, 255]);
    const out = annotateScreenshot(base, [{ box: { x: 5, y: 5, width: 20, height: 20 } }]);
    const img = decodePng(out);
    expect(img.width).toBe(40);
    expect(compareScreenshots(base, out).identical).toBe(false);
  });
});

describe('portableFunction (bundler keepNames compatibility)', () => {
  it('provides a local __name helper only when the source needs it', () => {
    const plain = (x: number) => x + 1;
    expect(portableFunction(plain, ['arg'])).toBe(plain);
    // Simulates what esbuild emits with keepNames: a reference to a bundle-scoped helper.
    const bundled = new Function('return (arg) => { const f = __name((v) => v * 2, "f"); return f(arg); }')() as (a: number) => number;
    expect(() => bundled(2)).toThrow(/__name/);
    const fixed = portableFunction(bundled, ['arg']);
    expect(fixed(2)).toBe(4);
    // The rebuilt function is still self-contained when serialized, as Playwright does.
    expect(new Function(`return (${fixed.toString()})`)()(5)).toBe(10);
  });
});
