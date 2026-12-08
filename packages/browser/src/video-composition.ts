/**
 * Multi-Video Composition — combine multiple recorded video clips into a
 * single output video with transitions, captions, and timeline management.
 */

import { ValidationError } from '@dream_engine/core';

export type TransitionType = 'none' | 'fade' | 'slide-left' | 'slide-right' | 'wipe' | 'zoom';

export interface VideoClip {
  /** Path to the source video file. */
  source: string;
  /** Clip start position on the timeline (seconds). */
  start: number;
  /** Clip duration on the timeline (seconds). */
  duration: number;
  /** Optional trim start within the source video (seconds). */
  trimStart?: number;
  /** Optional trim end within the source video (seconds). */
  trimEnd?: number;
  /** Optional caption text. */
  caption?: string;
}

export interface CompositionTimeline {
  clips: VideoClip[];
  /** Transitions between consecutive clips. */
  transitions: TransitionConfig[];
  /** Total duration of the composed video (seconds). */
  totalDuration: number;
  /** Output format. */
  outputFormat: 'mp4' | 'webm' | 'avi';
  /** Resolution. */
  resolution: { width: number; height: number };
}

export interface TransitionConfig {
  type: TransitionType;
  /** Transition duration (seconds). */
  duration: number;
  /** Which clip the transition occurs between (0 = first gap, etc.). */
  afterClip: number;
}

export interface CompositionPlan {
  timeline: CompositionTimeline;
  /** Estimated output file size in bytes. */
  estimatedSize: number;
  /** Recommended ffmpeg command. */
  ffmpegCommand: string;
}

/**
 * Creates a composition timeline from a list of clips.
 */
export function createTimeline(
  clips: VideoClip[],
  options: { outputFormat?: CompositionTimeline['outputFormat']; resolution?: { width: number; height: number } } = {},
): CompositionTimeline {
  if (clips.length === 0) throw new ValidationError('At least one clip is required');

  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const totalDuration = sorted.reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);

  return {
    clips: sorted,
    transitions: [],
    totalDuration,
    outputFormat: options.outputFormat ?? 'mp4',
    resolution: options.resolution ?? { width: 1920, height: 1080 },
  };
}

/**
 * Adds a transition between clips.
 */
export function addTransition(
  timeline: CompositionTimeline,
  type: TransitionType,
  duration: number,
  afterClipIndex: number,
): CompositionTimeline {
  if (type !== 'none' && duration <= 0) {
    throw new ValidationError('Transition duration must be > 0');
  }
  if (duration > 3) throw new ValidationError('Transition duration should be under 3 seconds');

  timeline.transitions.push({ type, duration, afterClip: afterClipIndex });
  return timeline;
}

/**
 * Generates an ffmpeg command for composing the videos.
 */
export function generateFfmpegCommand(timeline: CompositionTimeline): string {
  if (timeline.clips.length === 0) {
    throw new ValidationError('No clips in timeline');
  }

  const inputs: string[] = [];
  const filterParts: string[] = [];

  for (let i = 0; i < timeline.clips.length; i++) {
    const clip = timeline.clips[i]!;
    inputs.push(`-ss ${clip.trimStart ?? 0} -i "${clip.source}"`);

    if (clip.trimEnd) {
      filterParts.push(`[${i}:v]trim=0:${clip.trimEnd - (clip.trimStart ?? 0)},setpts=PTS-STARTPTS[v${i}];`);
      filterParts.push(`[${i}:a]atrim=0:${clip.trimEnd - (clip.trimStart ?? 0)},asetpts=PTS-STARTPTS[a${i}];`);
    } else {
      filterParts.push(`[${i}:v]setpts=PTS-STARTPTS[v${i}];`);
      filterParts.push(`[${i}:a]asetpts=PTS-STARTPTS[a${i}];`);
    }
  }

  // Build concat
  const streamMaps: string[] = timeline.clips.map((_, i) => `[v${i}][a${i}]`);
  const concatFilter = `[${streamMaps.join('')}]concat=n=${timeline.clips.length}:v=1:a=1[outv][outa]`;

  filterParts.push(concatFilter);

  const outputFormat = timeline.outputFormat;
  const outputPath = `composition.${outputFormat}`;

  return `ffmpeg ${inputs.join(' ')} -filter_complex "${filterParts.join(' ')}" -map "[outv]" -map "[outa]" -c:v libx264 -c:a aac -s ${timeline.resolution.width}x${timeline.resolution.height} "${outputPath}"`;
}

/**
 * Creates a composition plan with estimates.
 */
export function createCompositionPlan(
  clips: VideoClip[],
  options: { outputFormat?: CompositionTimeline['outputFormat']; resolution?: { width: number; height: number } } = {},
): CompositionPlan {
  const timeline = createTimeline(clips, options);

  // Estimate output size: ~2 MB per second of 1080p video
  const estimatedSize = Math.round(timeline.totalDuration * 2_000_000);
  const ffmpegCommand = generateFfmpegCommand(timeline);

  return { timeline, estimatedSize, ffmpegCommand };
}

/**
 * Validates that a composition timeline is well-formed.
 */
export function validateTimeline(timeline: CompositionTimeline): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (timeline.clips.length === 0) {
    errors.push('Timeline has no clips');
  }

  for (let i = 0; i < timeline.clips.length; i++) {
    const clip = timeline.clips[i]!;
    if (clip.duration <= 0) {
      errors.push(`Clip ${i} has non-positive duration`);
    }
    if (clip.trimEnd !== undefined && clip.trimStart !== undefined && clip.trimEnd <= clip.trimStart) {
      errors.push(`Clip ${i} has trimEnd <= trimStart`);
    }
  }

  for (const transition of timeline.transitions) {
    if (transition.afterClip < 0 || transition.afterClip >= timeline.clips.length) {
      errors.push(`Transition references invalid clip index ${transition.afterClip}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export { ValidationError };
