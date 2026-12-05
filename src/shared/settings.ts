import { z } from 'zod';

/** Aturan tiap field tanpa default; dipakai bersama oleh skema penuh dan skema patch. */
const fields = {
  activePrinter: z.string(),
  secretToken: z.string(),
  minimizeToTray: z.boolean(),
  startOnBoot: z.boolean(),
  locationName: z.string().max(100),
};

export const SettingsSchema = z.object({
  activePrinter: fields.activePrinter.default(''),
  secretToken: fields.secretToken.default(''),
  minimizeToTray: fields.minimizeToTray.default(true),
  startOnBoot: fields.startOnBoot.default(true),
  locationName: fields.locationName.default(''),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = Object.freeze(SettingsSchema.parse({}));

// Dibangun dari field tanpa default: zod 4 tetap mengisi default di dalam `.partial()`,
// sehingga patch akan menimpa field yang tidak dikirim.
export const SettingsPatchSchema = z.object(fields).partial().strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/**
 * Membaca settings dari data apa pun (misalnya isi config.json).
 * Setiap field divalidasi sendiri: field rusak kembali ke default tanpa
 * membuang field lain yang valid, dan key yang tidak dikenal dibuang.
 */
export function parseSettings(raw: unknown): Settings {
  const source: Record<string, unknown> =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const result: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const [key, fieldSchema] of Object.entries(SettingsSchema.shape)) {
    if (!(key in source)) continue;
    const parsed = fieldSchema.safeParse(source[key]);
    if (parsed.success) result[key] = parsed.data;
  }
  return result as Settings;
}
