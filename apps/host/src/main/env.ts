import path from 'node:path';
import { app } from 'electron';
import type { IceServer } from '@jrydesk/protocol';

const dev = !app.isPackaged;
const flag = (name: string) => dev && process.env[name] === '1';
const port = Number(dev ? process.env.JRYDESK_PORT : undefined);

/** Test switches. A packaged build ignores every one of them. */
export const env = {
  e2e: flag('JRYDESK_E2E'),
  /** Input for a made-up desktop must never reach the real one. */
  dryInput: flag('JRYDESK_DRY_INPUT') || flag('JRYDESK_FAKE_SCREEN'),
  /** Send a drawn desktop with two displays instead of the real screen; its clipboard is made up too. */
  fakeScreen: flag('JRYDESK_FAKE_SCREEN'),
  userData: (dev && process.env.JRYDESK_USER_DATA && path.resolve(process.env.JRYDESK_USER_DATA)) || null,
  /** Trust this update key and only print what would be installed. */
  updateKey: (dev && process.env.JRYDESK_UPDATE_KEY) || null,
  updatesFolder: (dev && process.env.JRYDESK_UPDATES_FOLDER) || null,
  /** A made-up system service; without it a development build never looks for the real one. */
  servicePipe: (dev && process.env.JRYDESK_SERVICE_PIPE) || null,
  /** How long a connection of the free plan lasts. */
  sessionMs: Number(dev ? process.env.JRYDESK_SESSION_MS : undefined) || null,
  /** STUN and TURN servers instead of those of the signaling server. */
  ice: dev && process.env.JRYDESK_ICE ? (JSON.parse(process.env.JRYDESK_ICE) as IceServer[]) : null,
  /** Devices on the network look for each other on this UDP port. Tests stay among themselves. */
  findPort: Number(dev ? process.env.JRYDESK_FIND_PORT : undefined) || null,
  port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null,
};
