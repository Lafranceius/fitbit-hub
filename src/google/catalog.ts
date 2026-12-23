// Every readable Google Health API data type, and how this app syncs it.
// Source: https://developers.google.com/health/data-types and /health/scopes (read 2026-12-21).
//
// Sync modes:
//   list     - GET  /v4/users/me/dataTypes/{type}/dataPoints   (raw points, filtered by local date)
//   daily    - POST .../dataPoints:dailyRollUp                    (one value per local day)
//   intraday - POST .../dataPoints:rollUp                         (fixed windows, e.g. 60 s heart rate)

export const SCOPE_BASE = 'https://www.googleapis.com/auth/googlehealth.';

export const READ_SCOPES = {
  activity: `${SCOPE_BASE}activity_and_fitness.readonly`,
  metrics: `${SCOPE_BASE}health_metrics_and_measurements.readonly`,
  sleep: `${SCOPE_BASE}sleep.readonly`,
  nutrition: `${SCOPE_BASE}nutrition.readonly`,
  mindfulness: `${SCOPE_BASE}mindfulness.readonly`,
  ecg: `${SCOPE_BASE}ecg.readonly`,
  irn: `${SCOPE_BASE}irn.readonly`,
  location: `${SCOPE_BASE}location.readonly`,
  profile: `${SCOPE_BASE}profile.readonly`,
  settings: `${SCOPE_BASE}settings.readonly`,
} as const;

export type ScopeKey = keyof typeof READ_SCOPES;
export type Kind = 'interval' | 'sample' | 'daily' | 'session' | 'catalog';

export interface TypeDef {
  id: string; // path form, kebab-case
  label: string;
  group: 'Activity' | 'Heart' | 'Sleep' | 'Body' | 'Vitals' | 'Nutrition' | 'Mind' | 'Workout';
  kind: Kind;
  scope: ScopeKey;
  beta?: boolean; // only on v4beta
  list?: boolean;
  daily?: boolean;
  intradayWindowS?: number;
  rollupMaxDays?: 14 | 90;
  /** Overrides the list filter field (defaults depend on kind). */
  filterField?: string;
  note?: string;
}

export const DATA_TYPES: TypeDef[] = [
  // Activity
  { id: 'steps', label: 'Steps', group: 'Activity', kind: 'interval', scope: 'activity', daily: true, intradayWindowS: 60 },
  { id: 'distance', label: 'Distance', group: 'Activity', kind: 'interval', scope: 'activity', daily: true, intradayWindowS: 60 },
  { id: 'floors', label: 'Floors', group: 'Activity', kind: 'interval', scope: 'activity', daily: true },
  { id: 'altitude', label: 'Altitude gain', group: 'Activity', kind: 'interval', scope: 'activity', daily: true },
  { id: 'total-calories', label: 'Calories burned', group: 'Activity', kind: 'interval', scope: 'activity', daily: true, intradayWindowS: 60, rollupMaxDays: 14 },
  { id: 'active-energy-burned', label: 'Active calories', group: 'Activity', kind: 'interval', scope: 'activity', daily: true },
  { id: 'active-minutes', label: 'Active minutes', group: 'Activity', kind: 'interval', scope: 'activity', daily: true, rollupMaxDays: 14 },
  { id: 'active-zone-minutes', label: 'Active Zone Minutes', group: 'Activity', kind: 'interval', scope: 'activity', daily: true },
  { id: 'time-in-heart-rate-zone', label: 'Time in HR zones', group: 'Heart', kind: 'interval', scope: 'activity', daily: true },
  { id: 'calories-in-heart-rate-zone', label: 'Calories in HR zones', group: 'Heart', kind: 'interval', scope: 'activity', daily: true, rollupMaxDays: 14 },
  { id: 'activity-level', label: 'Activity level (per minute)', group: 'Activity', kind: 'interval', scope: 'activity', list: true },
  { id: 'sedentary-period', label: 'Sedentary periods', group: 'Activity', kind: 'interval', scope: 'activity', list: true },
  { id: 'swim-lengths-data', label: 'Swim lengths', group: 'Workout', kind: 'interval', scope: 'activity', list: true },
  { id: 'exercise', label: 'Exercises', group: 'Workout', kind: 'session', scope: 'activity', list: true, filterField: 'exercise.interval.civil_start_time' },
  { id: 'daily-vo2-max', label: 'Cardio fitness (VO2 max), daily', group: 'Vitals', kind: 'daily', scope: 'activity', list: true },
  { id: 'vo2-max', label: 'VO2 max', group: 'Vitals', kind: 'sample', scope: 'activity', list: true },
  { id: 'run-vo2-max', label: 'Running VO2 max', group: 'Vitals', kind: 'sample', scope: 'activity', list: true },
  { id: 'speed', label: 'Speed', group: 'Workout', kind: 'sample', scope: 'activity', list: true, beta: true, note: 'Pixel Watch 3+' },
  { id: 'step-cadence', label: 'Step cadence', group: 'Workout', kind: 'sample', scope: 'activity', list: true, beta: true, note: 'Pixel Watch 3+' },
  { id: 'stride-length', label: 'Stride length', group: 'Workout', kind: 'sample', scope: 'activity', list: true, beta: true, note: 'Pixel Watch 3+' },
  { id: 'running-vertical-oscillation', label: 'Vertical oscillation', group: 'Workout', kind: 'sample', scope: 'activity', list: true, beta: true, note: 'Pixel Watch 3+' },

  // Heart & vitals
  { id: 'heart-rate', label: 'Heart rate', group: 'Heart', kind: 'sample', scope: 'metrics', daily: true, intradayWindowS: 60, rollupMaxDays: 14 },
  { id: 'daily-resting-heart-rate', label: 'Resting heart rate', group: 'Heart', kind: 'daily', scope: 'metrics', list: true },
  { id: 'daily-heart-rate-zones', label: 'Heart rate zones', group: 'Heart', kind: 'daily', scope: 'metrics', list: true },
  { id: 'heart-rate-variability', label: 'HRV (samples)', group: 'Heart', kind: 'sample', scope: 'metrics', list: true },
  { id: 'daily-heart-rate-variability', label: 'HRV, daily', group: 'Heart', kind: 'daily', scope: 'metrics', list: true },
  { id: 'heart-rate-notification', label: 'High/low HR notifications', group: 'Heart', kind: 'interval', scope: 'metrics', list: true, beta: true },
  { id: 'irregular-rhythm-notification', label: 'Irregular rhythm notifications', group: 'Heart', kind: 'session', scope: 'irn', list: true },
  { id: 'electrocardiogram', label: 'ECG', group: 'Heart', kind: 'session', scope: 'ecg', list: true },
  { id: 'oxygen-saturation', label: 'SpO2 (samples)', group: 'Vitals', kind: 'sample', scope: 'metrics', list: true },
  { id: 'daily-oxygen-saturation', label: 'SpO2, daily', group: 'Vitals', kind: 'daily', scope: 'metrics', list: true },
  { id: 'respiratory-rate-sleep-summary', label: 'Breathing rate (sleep)', group: 'Vitals', kind: 'sample', scope: 'metrics', list: true },
  { id: 'daily-respiratory-rate', label: 'Breathing rate, daily', group: 'Vitals', kind: 'daily', scope: 'metrics', list: true },
  { id: 'daily-sleep-temperature-derivations', label: 'Skin temperature (nightly)', group: 'Vitals', kind: 'daily', scope: 'metrics', list: true },
  { id: 'skin-temperature-sensors', label: 'Skin temperature sensors', group: 'Vitals', kind: 'sample', scope: 'metrics', list: true, beta: true },
  { id: 'core-body-temperature', label: 'Core body temperature', group: 'Vitals', kind: 'sample', scope: 'metrics', list: true },
  { id: 'blood-glucose', label: 'Blood glucose', group: 'Vitals', kind: 'sample', scope: 'metrics', list: true },

  // Body
  { id: 'weight', label: 'Weight', group: 'Body', kind: 'sample', scope: 'metrics', list: true },
  { id: 'body-fat', label: 'Body fat', group: 'Body', kind: 'sample', scope: 'metrics', list: true },
  { id: 'height', label: 'Height', group: 'Body', kind: 'sample', scope: 'metrics', list: true },

  // Sleep
  { id: 'sleep', label: 'Sleep', group: 'Sleep', kind: 'session', scope: 'sleep', list: true, filterField: 'sleep.interval.civil_end_time' },

  // Nutrition
  { id: 'hydration-log', label: 'Water', group: 'Nutrition', kind: 'session', scope: 'nutrition', list: true },
  { id: 'nutrition-log', label: 'Food log', group: 'Nutrition', kind: 'session', scope: 'nutrition', list: true },
  { id: 'food', label: 'Foods', group: 'Nutrition', kind: 'catalog', scope: 'nutrition', list: true },

  // Mind
  { id: 'mindfulness-session', label: 'Mindfulness sessions', group: 'Mind', kind: 'session', scope: 'mindfulness', list: true, beta: true },
];

export const typeById = new Map(DATA_TYPES.map((t) => [t.id, t]));

export const snake = (id: string) => id.replace(/-/g, '_');
export const camel = (id: string) => id.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());

/** The field a list call filters on (local/civil time). null = no time filter for this type. */
export function filterField(t: TypeDef): string | null {
  if (t.filterField) return t.filterField;
  const s = snake(t.id);
  switch (t.kind) {
    case 'interval':
    case 'session':
      return `${s}.interval.civil_start_time`;
    case 'sample':
      return `${s}.sample_time.civil_time`;
    case 'daily':
      return `${s}.date`;
    case 'catalog':
      return null;
  }
}

/** AIP-160 filter for local dates [from, to). Dates are YYYY-MM-DD. */
export function dateFilter(t: TypeDef, from: string, to: string): string | null {
  const f = filterField(t);
  if (!f) return null;
  return `${f} >= "${from}" AND ${f} < "${to}"`;
}

export function apiVersion(t: TypeDef): 'v4' | 'v4beta' {
  return t.beta ? 'v4beta' : 'v4';
}

export const ALL_READ_SCOPES = Object.values(READ_SCOPES);
