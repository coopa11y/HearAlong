export class MediaBusyError extends Error {
  constructor() {
    super("HearAlong is busy preparing audio. Try again shortly.");
  }
}

export class WorkLimit {
  private active = 0;
  private readonly owners = new Map<string, number>();
  constructor(
    private readonly global: number,
    private readonly perOwner: number,
  ) {}
  take(owner: string): () => void {
    const count = this.owners.get(owner) ?? 0;
    if (this.active >= this.global || count >= this.perOwner) throw new MediaBusyError();
    this.active++;
    this.owners.set(owner, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const remaining = (this.owners.get(owner) ?? 1) - 1;
      if (remaining) this.owners.set(owner, remaining);
      else this.owners.delete(owner);
    };
  }
  async run<T>(owner: string, work: () => Promise<T>): Promise<T> {
    const release = this.take(owner);
    try {
      return await work();
    } finally {
      release();
    }
  }
}

export const playbackAdmission = new WorkLimit(12, 3);
export const browseConcurrency = 8;
export const browseAdmission = new WorkLimit(browseConcurrency, 1);
