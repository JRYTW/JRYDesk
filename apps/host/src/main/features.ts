import { FEATURES, type Feature } from '@jrydesk/protocol';

/** What this host can do beyond 2.0. The only place to switch a feature on; what depends on the PC is decided by its caller. */
const SUPPORTED: Record<Feature, boolean> = {
  people: true, record: true, auto: true, code: true, wake: true,
  clip: true, tree: true, resume: true, draw: true, print: true, privacy: true, tunnel: true,
  desk: true, sas: true, wallpaper: true, lan: true, presence: true, limit: true, touch: false, tv: false,
};

export const hostFeatures = (available: (f: Feature) => boolean = () => true): Feature[] => FEATURES.filter((f) => SUPPORTED[f] && available(f));
