import { createId } from '@cc-editor/core';

export interface LinkageEvent {
  propagationId: string;
  source: '2d' | '3d' | 'data' | 'ui';
  type: 'select' | 'move' | 'alarm';
  targetId: string | null;
  businessId?: string | null;
  floorId?: string | null;
  payload?: unknown;
}

/**
 * Prevents circular ping-pong updates during bidirectional 2D <-> 3D linkage
 * by deduplicating (propagationId, handlerKey) pairs.
 */
export class LinkageDispatcher {
  private readonly visited = new Map<string, Set<string>>();
  private readonly maxTrackedPropagations = 64;
  private readonly order: string[] = [];

  public createPropagationId(prefix = 'prop'): string {
    return createId(prefix);
  }

  public dispatchOnce(propagationId: string, handlerKey: string, fn: () => void): boolean {
    let seen = this.visited.get(propagationId);
    if (!seen) {
      seen = new Set();
      this.visited.set(propagationId, seen);
      this.order.push(propagationId);
      while (this.order.length > this.maxTrackedPropagations) {
        const oldest = this.order.shift()!;
        this.visited.delete(oldest);
      }
    }
    if (seen.has(handlerKey)) {
      return false;
    }
    seen.add(handlerKey);
    fn();
    return true;
  }

  public clear(): void {
    this.visited.clear();
    this.order.length = 0;
  }
}
