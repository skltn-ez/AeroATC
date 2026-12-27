import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function read(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), 'utf8');
}

describe('AeroATC branding', () => {
  it('index.html uses AeroATC and has no capitalized Glideslope', () => {
    const s = read('index.html');
    expect(s).toContain('AeroATC');
    expect(s).not.toMatch(/Glideslope/);
  });

  it('src/main.tsx uses AeroATC and has no capitalized Glideslope', () => {
    const s = read('src/main.tsx');
    expect(s).toContain('AeroATC');
    expect(s).not.toMatch(/Glideslope/);
  });

  it('src/ui/App.tsx uses AeroATC and has no capitalized Glideslope', () => {
    const s = read('src/ui/App.tsx');
    expect(s).toContain('AeroATC');
    expect(s).not.toMatch(/Glideslope/);
  });

  it('src/ui/overlays.tsx contains "Glideslope" exactly once (the credit) and both GitHub links', () => {
    const s = read('src/ui/overlays.tsx');
    const matches = s.match(/Glideslope/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(s).toContain('https://github.com/omeiirr/glideslope');
    expect(s).toContain('https://github.com/skltn-ez/AeroATC');
  });

  it('package.json has the name aeroatc', () => {
    const pkg = JSON.parse(read('package.json')) as { name?: string };
    expect(pkg.name).toBe('aeroatc');
  });
});
