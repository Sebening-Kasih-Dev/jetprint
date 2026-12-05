import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, SettingsPatchSchema, parseSettings } from '../../src/shared/settings';

describe('parseSettings', () => {
  test('returns defaults for non-object input', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('x')).toEqual(DEFAULT_SETTINGS);
  });

  test('drops legacy and unknown keys', () => {
    const s = parseSettings({ telegramBotToken: 'a', telegramChatId: 'b', documentUrlPath: 'c', secretToken: 't' });
    expect(s).toEqual({ ...DEFAULT_SETTINGS, secretToken: 't' });
  });

  test('keeps valid fields when one field is invalid', () => {
    expect(parseSettings({ activePrinter: 'LBL', startOnBoot: 'yes' })).toEqual({ ...DEFAULT_SETTINGS, activePrinter: 'LBL' });
  });

  test('locationName longer than 100 characters falls back to default', () => {
    expect(parseSettings({ locationName: 'x'.repeat(101) })).toEqual(DEFAULT_SETTINGS);
  });
});

describe('SettingsPatchSchema', () => {
  test('patch schema rejects unknown keys', () => {
    expect(SettingsPatchSchema.safeParse({ evil: 1 }).success).toBe(false);
  });

  test('patch schema does not fill missing keys with defaults', () => {
    expect(SettingsPatchSchema.parse({ activePrinter: 'A' })).toEqual({ activePrinter: 'A' });
  });

  test('patch schema accepts a partial valid patch', () => {
    expect(SettingsPatchSchema.safeParse({ activePrinter: 'A' }).success).toBe(true);
  });
});
