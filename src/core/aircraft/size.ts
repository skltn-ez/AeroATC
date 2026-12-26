/** Aircraft dimensions (metres), used by the 3D view and by ground-control logic. */
export interface AircraftSize {
  len: number;
  span: number;
}

/** Published overall dimensions, rounded. */
export const SIZES: Record<string, AircraftSize> = {
  B738: { len: 39.5, span: 35.8 },
  B38M: { len: 39.5, span: 35.9 },
  A320: { len: 37.6, span: 35.8 },
  A20N: { len: 37.6, span: 35.8 },
  A321: { len: 44.5, span: 35.8 },
  E190: { len: 36.2, span: 28.7 },
  E195: { len: 38.7, span: 28.7 },
  A332: { len: 58.8, span: 60.3 },
  A333: { len: 63.7, span: 60.3 },
  B772: { len: 63.7, span: 60.9 },
  B77W: { len: 73.9, span: 64.8 },
  B789: { len: 62.8, span: 60.1 },
  A388: { len: 72.7, span: 79.8 },
  PC12: { len: 14.4, span: 16.3 },
  AT72: { len: 27.2, span: 27.1 },
  DH8D: { len: 32.8, span: 28.4 },
  CRJ2: { len: 26.8, span: 21.2 },
  DHC6: { len: 15.8, span: 19.8 },
  D228: { len: 16.6, span: 17 },
};

export function sizeFor(type: string): AircraftSize {
  return SIZES[type] ?? SIZES.B738!;
}
