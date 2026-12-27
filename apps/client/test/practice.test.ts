import type { InputMessage } from '@jrydesk/protocol';
import { describe, expect, it } from 'vitest';
import { STEPS, over, play, sceneOf, type StepId } from '../src/ui/practice.ts';

const H = 400;
const run = (step: StepId, ...msgs: InputMessage[]) => msgs.reduce((s, m) => play(step, s, m, H), sceneOf(step, H));
const btn = (b: 'left' | 'right' | 'middle', down: boolean): InputMessage => ({ t: 'btn', b, down });

describe('tutorial desktop', () => {
  it('is never finished before anybody has done anything', () => {
    for (const step of STEPS) expect(play(step, sceneOf(step, H), { t: 'release' }, H).done).toBe(false);
  });
  it('move: the cursor reaches the envelope', () => {
    expect(run('move', { t: 'rel', dx: -40, dy: 0 }).done).toBe(false);
    const s = run('move', { t: 'rel', dx: -280, dy: -140 });
    expect(over(s)).toBe(true);
    expect(s.done).toBe(true);
    expect(run('move', { t: 'move', x: 170 / 600, y: 0.36 }).done).toBe(true);
  });
  it('tap: only a left click on the envelope opens it', () => {
    expect(run('tap', btn('right', true)).done).toBe(false);
    expect(run('tap', { t: 'rel', dx: 250, dy: 0 }, btn('left', true)).done).toBe(false);
    expect(run('tap', btn('left', true)).done).toBe(true);
  });
  it('drag: counts once the card has been let go somewhere else', () => {
    const held = run('drag', btn('left', true), { t: 'rel', dx: -120, dy: -60 });
    expect(held).toMatchObject({ held: true, done: false, thing: { x: 180 } });
    expect(play('drag', held, btn('left', false), H)).toMatchObject({ held: false, done: true });
    expect(run('drag', { t: 'rel', dx: -120, dy: -60 }).thing.x).toBe(300);
    expect(run('drag', btn('left', true), btn('left', false)).done).toBe(false);
  });
  it('right and scroll', () => {
    expect(run('right', btn('left', true)).done).toBe(false);
    expect(run('right', btn('right', true)).menu).not.toBeNull();
    expect(run('scroll', { t: 'wheel', dx: 0, dy: -400 }).done).toBe(false);
    expect(run('scroll', { t: 'wheel', dx: 0, dy: 400 }).done).toBe(true);
  });
});
