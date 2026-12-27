export interface GestureMove {
  dx: number;
  dy: number;
  k: number;
  px: number;
  py: number;
}

interface Ptr {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  touch: boolean;
}

/** Tracks pointers for pan, pinch zoom and tap. No DOM. */
export class MapGesture {
  private ptrs: Ptr[] = [];
  private total = 0;
  private moved = false;
  private cancelled = false;
  // A single pointer must pass this before it pans.
  private needThreshold = true;
  private refX = 0;
  private refY = 0;
  private refDist = 0;

  get active(): boolean {
    return this.ptrs.length > 0;
  }

  down(id: number, x: number, y: number, touch: boolean): void {
    const existing = this.ptrs.findIndex((p) => p.id === id);
    if (existing >= 0) {
      // Replace the pointer but keep its place in the list.
      this.ptrs.splice(existing, 1, { id, x, y, startX: x, startY: y, touch });
      this.total++;
      if (existing < 2 && this.ptrs.length >= 2) {
        this.resetRef();
      } else if (this.ptrs.length === 1) {
        this.refX = x;
        this.refY = y;
        this.needThreshold = true;
      }
      return;
    }

    if (this.ptrs.length === 0) {
      // New gesture.
      this.total = 0;
      this.moved = false;
      this.cancelled = false;
      this.needThreshold = true;
    }

    this.ptrs.push({ id, x, y, startX: x, startY: y, touch });
    this.total++;

    // A second finger starts a pinch: reset so the map does not jump.
    if (this.ptrs.length === 2) {
      this.resetRef();
    }
  }

  move(id: number, x: number, y: number): GestureMove | null {
    const p = this.ptrs.find((q) => q.id === id);
    if (!p) return null;
    p.x = x;
    p.y = y;

    if (this.ptrs.length >= 2) {
      const a = this.ptrs[0]!;
      const b = this.ptrs[1]!;
      // Third and later pointers do not move the map.
      if (p !== a && p !== b) return null;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dist = Math.max(20, Math.hypot(b.x - a.x, b.y - a.y));
      const dx = mx - this.refX;
      const dy = my - this.refY;
      const k = dist / this.refDist;
      this.refX = mx;
      this.refY = my;
      this.refDist = dist;
      this.moved = true;
      return { dx, dy, k, px: mx, py: my };
    }

    // One pointer: pan.
    const p0 = this.ptrs[0];
    if (!p0 || p !== p0) return null;
    if (this.needThreshold) {
      const dist = Math.hypot(p0.x - p0.startX, p0.y - p0.startY);
      const threshold = p0.touch ? 10 : 4;
      if (dist < threshold) return null;
      // First move past the threshold: pan the whole way from the start.
      this.needThreshold = false;
      this.moved = true;
      const dx = p0.x - p0.startX;
      const dy = p0.y - p0.startY;
      this.refX = p0.x;
      this.refY = p0.y;
      return { dx, dy, k: 1, px: p0.x, py: p0.y };
    }

    const dx = p0.x - this.refX;
    const dy = p0.y - this.refY;
    this.refX = p0.x;
    this.refY = p0.y;
    this.moved = true;
    return { dx, dy, k: 1, px: p0.x, py: p0.y };
  }

  up(id: number): boolean {
    const idx = this.ptrs.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    const wasActive = idx < 2;
    this.ptrs.splice(idx, 1);

    if (this.ptrs.length === 0) {
      const tap = !this.cancelled && !this.moved && this.total === 1;
      this.needThreshold = true;
      return tap;
    }

    // One of the two driving pointers lifted: reset so there is no jump.
    if (wasActive && this.ptrs.length >= 2) {
      this.resetRef();
    } else if (wasActive && this.ptrs.length === 1) {
      // The remaining finger pans at once after a pinch.
      this.resetRef();
      this.needThreshold = false;
    }
    return false;
  }

  cancel(id: number): void {
    const idx = this.ptrs.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const wasActive = idx < 2;
    this.ptrs.splice(idx, 1);
    // No tap now, and no later pointer in this gesture is a tap.
    this.cancelled = true;
    if (this.ptrs.length === 0) {
      this.needThreshold = true;
      return;
    }
    if (wasActive && this.ptrs.length >= 2) {
      this.resetRef();
    } else if (wasActive && this.ptrs.length === 1) {
      this.resetRef();
      this.needThreshold = false;
    }
  }

  private resetRef(): void {
    const a = this.ptrs[0];
    const b = this.ptrs[1];
    if (a && b) {
      this.refX = (a.x + b.x) / 2;
      this.refY = (a.y + b.y) / 2;
      this.refDist = Math.max(20, Math.hypot(b.x - a.x, b.y - a.y));
      return;
    }
    if (a) {
      this.refX = a.x;
      this.refY = a.y;
      this.refDist = 0;
    }
  }
}
