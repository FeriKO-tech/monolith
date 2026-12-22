// Shared narrow type guards and safe unknown payload accessors (zero explicit any)

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): UnknownRecord | null {
  return isRecord(value) ? value : null;
}

export function readString(
  record: UnknownRecord | null | undefined,
  key: string
): string | undefined {
  const val = record?.[key];
  return typeof val === 'string' ? val : undefined;
}

export function readNumber(
  record: UnknownRecord | null | undefined,
  key: string
): number | undefined {
  const val = record?.[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function readBoolean(
  record: UnknownRecord | null | undefined,
  key: string
): boolean | undefined {
  const val = record?.[key];
  return typeof val === 'boolean' ? val : undefined;
}

export function readArray(record: UnknownRecord | null | undefined, key: string): unknown[] {
  const val = record?.[key];
  return Array.isArray(val) ? val : [];
}

export function readRecord(
  record: UnknownRecord | null | undefined,
  key: string
): UnknownRecord | null {
  return asRecord(record?.[key]);
}

export function getErrorName(err: unknown): string {
  if (err instanceof Error) return err.name;
  if (isRecord(err) && typeof err.name === 'string') return err.name;
  return '';
}

export function getErrorMessage(err: unknown, fallback = ''): string {
  if (err instanceof Error && err.message) return err.message;
  if (isRecord(err) && typeof err.message === 'string' && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}
