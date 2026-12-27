import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** On Windows a virus scanner can hold the file open for a moment. */
export async function replace(temp: string, file: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(temp, file);
    } catch (e) {
      if (attempt === 5) throw e;
      await delay(50 * attempt);
    }
  }
}
