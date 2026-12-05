export type LogLevel = 'info' | 'success' | 'print' | 'warn' | 'error';

export interface LogEntry {
  /** ISO 8601 */
  time: string;
  level: LogLevel;
  message: string;
}
