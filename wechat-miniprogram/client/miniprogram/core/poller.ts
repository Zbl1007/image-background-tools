export interface Timer {
  set(fn: () => void, ms: number): unknown
  clear(id: unknown): void
}

interface PollingRun<T> {
  onUpdate: (value: T) => void
  onError: (error: unknown) => void
  pending?: { id: unknown }
}

const MIN_INTERVAL_MS = 1500

export class Poller<T> {
  private readonly intervalMs: number
  private readonly timer: Timer
  private active: PollingRun<T> | null = null
  private paused: PollingRun<T> | null = null

  constructor(
    private readonly fetch: () => Promise<T>,
    private readonly isFinal: (v: T) => boolean,
    opts: { intervalMs?: number; timer: Timer },
  ) {
    const intervalMs = opts.intervalMs ?? MIN_INTERVAL_MS
    this.intervalMs = Number.isFinite(intervalMs) ? Math.max(MIN_INTERVAL_MS, intervalMs) : MIN_INTERVAL_MS
    this.timer = opts.timer
  }

  start(onUpdate: (v: T) => void, onError: (e: unknown) => void): void {
    this.stop()
    const run = { onUpdate, onError }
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
    if (this.paused) this.start(this.paused.onUpdate, this.paused.onError)
  }

  stop(): void {
    this.pause()
    this.paused = null
  }

  private async poll(run: PollingRun<T>): Promise<void> {
    try {
      const value = await this.fetch()
      // A pause, restart, or stop invalidates any response from this run.
      if (this.active !== run) return

      if (this.isFinal(value)) this.stop()
      run.onUpdate(value)
      if (this.active !== run) return

      run.pending = {
        id: this.timer.set(() => {
          if (this.active !== run) return
          run.pending = undefined
          void this.poll(run)
        }, this.intervalMs),
      }
    } catch (error) {
      if (this.active !== run) return
      this.stop()
      run.onError(error)
    }
  }
}
