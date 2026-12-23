// One tab at a time owns the piano and the link to an iPad: the one opened or looked at last. A forgotten tab in the
// background would otherwise keep the (possibly dead) piano port open and the iPad connected to itself.
type Claim = { from: string };
type Listener = (owns: boolean) => void;

export class ActiveTab {
  private readonly id = Math.random().toString(36).slice(2);
  private readonly channel?: BroadcastChannel;
  private listeners = new Set<Listener>();
  owns = true;

  constructor(name = 'piano-practice-tab') {
    if (typeof BroadcastChannel === 'undefined' || typeof document === 'undefined') return;
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (e: MessageEvent<Claim>) => {
      if (e.data?.from !== this.id) this.set(false);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.owns) this.claim();
    });
    if (document.visibilityState === 'visible') this.claim();
  }

  /** Tell the other tabs to let go, then take over. */
  claim() {
    this.channel?.postMessage({ from: this.id } satisfies Claim);
    this.set(true);
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private set(owns: boolean) {
    if (owns === this.owns) return;
    this.owns = owns;
    for (const fn of [...this.listeners]) fn(owns);
  }
}

let singleton: ActiveTab | undefined;
export const getActiveTab = () => (singleton ??= new ActiveTab());
