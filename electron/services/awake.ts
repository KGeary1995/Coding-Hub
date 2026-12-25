/** The part of Electron's powerSaveBlocker used here. */
export interface Blocker { start(type: 'prevent-app-suspension'): number; stop(id: number): unknown }
/** What decides it. `wanted`: the setting. `reached`: a phone, another computer or an assistant has a way in. */
export interface AwakeFacts { wanted: boolean; onBattery: boolean; reached: boolean }

/**
 * Settings → Keep this computer awake while it is plugged in (on unless turned off): a computer that fell asleep answers
 * no phone, and a Mac may sleep a minute after its last agent stops. It holds off only the sleep that comes from being
 * idle: the screen still turns off, and a closed lid, the Sleep command and a battery work as ever. The system drops the
 * hold by itself when Trace ends.
 */
export class KeepAwake {
  private id: number | null = null;
  constructor(private blocker: Blocker, private facts: () => AwakeFacts) {}
  get holding() { return this.id !== null; }
  /** Holds or lets go, as things are now; facts that cannot be read let go. */
  apply() {
    let hold = false; try { const { wanted, onBattery, reached } = this.facts(); hold = wanted && !onBattery && reached; } catch { /* Let go. */ }
    if (hold && this.id === null) this.id = this.blocker.start('prevent-app-suspension');
    else if (!hold && this.id !== null) { const id = this.id; this.id = null; this.blocker.stop(id); }
  }
}
