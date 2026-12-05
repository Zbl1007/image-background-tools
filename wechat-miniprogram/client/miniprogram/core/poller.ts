export interface Timer {
  set(fn: () => void, ms: number): unknown
  clear(id: unknown): void
}

type ShouldRetry = (error: unknown, consecutiveFailures: number) => boolean

interface PollingRun<T> {
  onUpdate: (value: T) => void
  onError: (error: unknown) => void
  consecutiveFailures: number
  pending?: { id: unknown }
}

const MIN_INTERVAL_MS = 1500

export function retryTransient(maxConsecutive = 3): ShouldRetry {
  return (error, consecutiveFailures) => {
    if (typeof error !== 'object' || error === null) return false
    const { code, status } = error as { code?: unknown; status?: unknown }
    return consecutiveFailures <= maxConsecutive && (
      code === 'NETWORK' || code === 'RATE_LIMITED' || (typeof status === 'number' && status >= 500)
    )
  }
}

export class Poller<T> {
  private readonly intervalMs: number
  private readonly timer: Timer
  private readonly shouldRetry: ShouldRetry
  private active: PollingRun<T> | null = null
  private paused: PollingRun<T> | null = null

  constructor(
    private readonly fetch: () => Promise<T>,
    private readonly isFinal: (v: T) => boolean,
    opts: { intervalMs?: number; timer: Timer; shouldRetry?: ShouldRetry },
  ) {
    const intervalMs = opts.intervalMs ?? MIN_INTERVAL_MS
    this.intervalMs = Number.isFinite(intervalMs) ? Math.max(MIN_INTERVAL_MS, intervalMs) : MIN_INTERVAL_MS
    this.timer = opts.timer
    this.shouldRetry = opts.shouldRetry ?? (() => false)
  }

  start(onUpdate: (v: T) => void, onError: (e: unknown) => void): void {
    this.stop()
    const run = { onUpdate, onError, consecutiveFailures: 0 }
    this.active = run
    void this.poll(run)
  }

  pause(): void {
    const run = this.active
    if (!run) return

    this.active = null
    this.paused = run
    if (run.pending) {
      this.timer.clear(run.pending.id)
      run.pending = undefined
    }
  }

  resume(): void {
    if (!this.paused) return

    // Give the resumed run a new identity so older requests stay invalidated.
    this.active = { ...this.paused }
    this.paused = null
    void this.poll(this.active)
  }

  stop(): void {
    this.pause()
    this.paused = null
  }

  private async poll(run: PollingRun<T>): Promise<void> {
    try {
      let value: T
      try {
        value = await this.fetch()
      } catch (error) {
        if (this.active !== run) return

        run.consecutiveFailures++
        if (!this.shouldRetry(error, run.consecutiveFailures)) throw error
        this.schedule(run)
        return
      }
      // A pause, restart, or stop invalidates any response from this run.
      if (this.active !== run) return

      run.consecutiveFailures = 0
      if (this.isFinal(value)) this.stop()
      run.onUpdate(value)
      this.schedule(run)
    } catch (error) {
      if (this.active !== run) return
      this.stop()
      run.onError(error)
    }
  }

  private schedule(run: PollingRun<T>): void {
    if (this.active !== run) return

    run.pending = {
      id: this.timer.set(() => {
        if (this.active !== run) return
        run.pending = undefined
        void this.poll(run)
      }, this.intervalMs),
    }
  }
}
