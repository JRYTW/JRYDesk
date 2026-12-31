import { app } from 'electron';
import type { EncoderView, RtcStats } from '../shared/ipc.ts';

const NAMES: Record<string, string> = { H264: 'H.264', H265: 'HEVC' };

/** `cards`: names of the graphics cards. Chromium only tells who made the encoder. */
export function encoderView({ hardware, codec, encoder }: Pick<RtcStats, 'hardware' | 'codec' | 'encoder'>, cards: readonly string[]): EncoderView {
  const maker = /nvidia|amd|intel|qualcomm/i.exec(encoder)?.[0].toLowerCase();
  const device = hardware && maker ? cards.find((c) => c.toLowerCase().includes(maker)) : undefined;
  return { encoder: hardware ? 'hardware' : 'software', codec: NAMES[codec] ?? codec, ...(device ? { device } : {}) };
}

export async function graphicsCards(): Promise<string[]> {
  const info = (await app.getGPUInfo('complete').catch(() => null)) as { gpuDevice?: { deviceString?: string }[] } | null;
  return (info?.gpuDevice ?? []).map((d) => d.deviceString ?? '').filter(Boolean);
}
