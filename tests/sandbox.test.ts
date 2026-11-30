import { describe, expect, it } from 'vitest';
import { closestApproach, OSPREY_SONG, pushOut, songProgress, surfaceBelow, type Solid } from '../src/sandbox/rules';
import { PEOPLE } from '../src/sandbox/people';
import { groundHeight, PERCH, START } from '../src/sandbox/world';

const stump: Solid = { kind: 'cyl', x: 0, z: 0, r: 1, top: 1 };

describe('sandbox', () => {
  it('stands you on a stump only when your feet are near its top', () => {
    expect(surfaceBelow([stump], 0, 0, 0, 0.8).height).toBe(1);
    expect(surfaceBelow([stump], 0, 0, 0, 0).height).toBe(0);
    expect(surfaceBelow([stump], 0, 3, 0, 0.8).height).toBe(0);
  });

  it('pushes you out of things too tall to step onto', () => {
    const { x } = pushOut([stump], 0.5, 0, 0);
    expect(x).toBeCloseTo(1.35);
    expect(pushOut([stump], 0.5, 0, 0.9)).toEqual({ x: 0.5, z: 0 });
  });

  it('knows the osprey song', () => {
    expect(songProgress([])).toBe('partial');
    expect(songProgress(['mid'])).toBe('partial');
    expect(songProgress(['low'])).toBe('wrong');
    expect(songProgress([...OSPREY_SONG])).toBe('done');
  });

  it('measures how near a flight passes a target', () => {
    const r = closestApproach({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 10 });
    expect(r.distance).toBeCloseTo(1);
    expect(r.along).toBeCloseTo(10);
  });

  it('starts you, and everyone you can talk to, on dry ground', () => {
    expect(groundHeight(START.x, START.z)).toBeGreaterThan(0);
    for (const p of PEOPLE) expect(groundHeight(p.x, p.z), p.id).toBeGreaterThan(-0.3);
  });

  it('keeps the osprey tower out in the deep water, so the drowned pillars are the only way up', () => {
    expect(groundHeight(PERCH.x, PERCH.z)).toBeLessThan(-1);
  });
});
