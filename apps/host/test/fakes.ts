import os from 'node:os';
import path from 'node:path';
import { ClipFolders } from '../src/main/clip-folders.ts';
import { ClipboardHub } from '../src/main/clipboard-sync.ts';
import { FakeClipboard } from '../src/main/fake-clipboard.ts';
import type { LiveDeps } from '../src/main/live-session.ts';
import { UploadStore } from '../src/main/upload-store.ts';

/** What a session needs from its PC, for tests that look at something else. */
export const quietPc = (): Omit<LiveDeps, 'auth' | 'features' | 'input' | 'send'> => ({
  hostName: 'PC',
  displays: { list: () => [{ id: '1', name: 'A', width: 100, height: 100, primary: true }], bounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) },
  cursor: () => null, wake: () => null, lan: () => null, wallpaper: async () => '',
  clipboard: new ClipboardHub(new FakeClipboard(() => {}), new ClipFolders(path.join(os.tmpdir(), 'jrydesk-unused'))),
  files: { roots: async () => [], uploadDir: () => '', store: new UploadStore(null) },
  video: { quality: () => {}, behind: () => {}, display: () => {}, audio: () => {} },
  system: async () => true, chat: () => {}, draw: () => {}, privacy: { on: () => false, set: () => {} }, place: () => ({ where: 'user', service: false }), trusts: true,
  presence: () => null, limit: () => null, badge: () => {}, moved: () => {},
  bye: () => {}, changed: () => {},
});
