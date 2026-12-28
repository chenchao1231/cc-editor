export type AlarmLevel = 'warning' | 'critical';

export interface RealtimeAlarmState {
  businessId: string;
  level: AlarmLevel;
  message: string;
  triggeredAt: string;
  sourceVersion?: number;
}

/**
 * Holds ONLY transient realtime state.
 * Completely isolated from ProjectDocument so saving never persists alarm colors.
 * Keeps per-device version tombstones even after clearAlarm so delayed stale alarms
 * can NEVER resurrect a cleared alarm!
 */
export class RuntimeStateStore {
  private readonly alarms = new Map<string, RealtimeAlarmState>();
  private readonly lastVersions = new Map<string, number>();
  private readonly listeners = new Set<(alarms: RealtimeAlarmState[]) => void>();

  public setAlarm(alarm: RealtimeAlarmState): boolean {
    const lastVer = this.lastVersions.get(alarm.businessId);
    if (
      lastVer !== undefined &&
      alarm.sourceVersion !== undefined &&
      alarm.sourceVersion <= lastVer
    ) {
      return false;
    }
    if (alarm.sourceVersion !== undefined) {
      this.lastVersions.set(alarm.businessId, alarm.sourceVersion);
    }
    this.alarms.set(alarm.businessId, alarm);
    this.emit();
    return true;
  }

  public clearAlarm(businessId: string, sourceVersion?: number): boolean {
    const lastVer = this.lastVersions.get(businessId);
    if (sourceVersion !== undefined) {
      if (lastVer !== undefined && sourceVersion < lastVer) {
        return false;
      }
      this.lastVersions.set(businessId, sourceVersion);
    }
    if (!this.alarms.delete(businessId)) return false;
    this.emit();
    return true;
  }

  public clearAll(resetVersions = false): void {
    const hadAlarms = this.alarms.size > 0;
    this.alarms.clear();
    if (resetVersions) {
      this.lastVersions.clear();
    }
    if (hadAlarms) {
      this.emit();
    }
  }

  public getAlarm(businessId: string): RealtimeAlarmState | undefined {
    return this.alarms.get(businessId);
  }

  public getAllAlarms(): RealtimeAlarmState[] {
    return [...this.alarms.values()];
  }

  public onChange(listener: (alarms: RealtimeAlarmState[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.getAllAlarms());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getAllAlarms();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
