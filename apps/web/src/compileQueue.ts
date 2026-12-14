export interface QueuedCompileCallbacks<T> {
  compile: (requestId: number) => Promise<T>;
  onStart?: (requestId: number) => void;
  onSuccess: (requestId: number, result: T) => void;
  onError: (requestId: number, error: unknown) => void;
  onIdle?: () => void;
}

/**
 * Coordinates 1500 ms debounced auto-compile, single-flight execution, one-shot follow-up
 * queueing when edits land mid-compile, and monotonic request-id stale-response filtering.
 */
export class CompileQueue<T> {
  private readonly delayMs: number;
  private readonly callbacks: QueuedCompileCallbacks<T>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private pendingFollowUp = false;
  private latestIssuedId = 0;
  private disposed = false;

  constructor(callbacks: QueuedCompileCallbacks<T>, delayMs = 1500) {
    this.callbacks = callbacks;
    this.delayMs = delayMs;
  }

  get isRunning(): boolean {
    return this.inFlight;
  }

  get hasPendingFollowUp(): boolean {
    return this.pendingFollowUp;
  }

  get latestRequestId(): number {
    return this.latestIssuedId;
  }

  /**
   * Schedules a compile `delayMs` after typing stops, coalescing rapid consecutive calls.
   */
  scheduleDebounced(): void {
    if (this.disposed) return;
    if (this.inFlight) {
      this.pendingFollowUp = true;
    }
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.triggerNow();
    }, this.delayMs);
  }

  /**
   * Triggers a compile immediately, or queues exactly one follow-up if a compile is already running.
   */
  async triggerNow(): Promise<void> {
    if (this.disposed) return;
    this.clearTimer();
    if (this.inFlight) {
      this.pendingFollowUp = true;
      return;
    }

    this.inFlight = true;
    const requestId = ++this.latestIssuedId;
    this.callbacks.onStart?.(requestId);

    try {
      const result = await this.callbacks.compile(requestId);
      if (!this.disposed && requestId === this.latestIssuedId) {
        this.callbacks.onSuccess(requestId, result);
      }
    } catch (err) {
      if (!this.disposed && requestId === this.latestIssuedId) {
        this.callbacks.onError(requestId, err);
      }
    } finally {
      this.inFlight = false;
      if (!this.disposed && this.pendingFollowUp) {
        this.pendingFollowUp = false;
        await this.triggerNow();
      } else if (!this.disposed && requestId === this.latestIssuedId && !this.inFlight) {
        this.callbacks.onIdle?.();
      }
    }
  }

  /**
   * Cancels any pending debounced trigger without affecting an active compile.
   */
  cancelScheduled(): void {
    this.clearTimer();
  }

  /**
   * Bumps latestRequestId manually (for example if a response resolves out-of-order after reset).
   */
  invalidatePending(): void {
    this.clearTimer();
    this.pendingFollowUp = false;
    this.latestIssuedId++;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.pendingFollowUp = false;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
