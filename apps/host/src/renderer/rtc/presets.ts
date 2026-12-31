import type { QualityPreset } from '@jrydesk/protocol';
import type { Level } from './auto-quality.ts';

interface Preset extends Level {
  maxBitrate: number;
}

/**
 * Text has to stay readable, so on a slow link every preset gives up frames, never pixels: WebRTC
 * has no lower limit of its own for resolution, and `smooth` already starts at the smallest size
 * that is still legible. The `text` hint also keeps refining a picture that has stopped moving.
 */
export const DEGRADATION: RTCDegradationPreference = 'maintain-resolution';

export const PRESETS: Record<QualityPreset, Preset> = {
  // AutoQuality replaces all but the limit. The limit stays high, or WebRTC would not look for more bandwidth.
  auto: { maxBitrate: 25_000_000, maxFramerate: 60, longSide: 1920, hint: 'motion' },
  smooth: { maxBitrate: 4_000_000, maxFramerate: 60, longSide: 1280, hint: 'motion' },
  balanced: { maxBitrate: 10_000_000, maxFramerate: 60, longSide: 1920, hint: 'text' },
  sharp: { maxBitrate: 25_000_000, maxFramerate: 30, longSide: Infinity, hint: 'text' },
};

/**
 * Longest side in pixels; larger displays are scaled down to it. `displayLongSide` comes from the main process. The track must not be asked: until its first frame
 * getSettings() reports the constraint (7680), which once shrank a 2560 desktop to 640.
 */
export const scaleFor = (longSide: number, displayLongSide: number) => Math.max(1, displayLongSide / longSide);
