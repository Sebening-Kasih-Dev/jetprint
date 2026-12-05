import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { resolvePaths } from '../../src/main/paths';

const userData = join('/home', 'u', 'AppData', 'JetPrint');
const cwd = join('/repo', 'jetprint');

describe('resolvePaths', () => {
  test('packaged app keeps everything under userData', () => {
    expect(resolvePaths({ isPackaged: true, userData, cwd })).toEqual({
      configFile: join(userData, 'config.json'),
      tempDir: join(userData, 'temp_prints'),
      logFile: join(userData, 'logs', 'app.log'),
    });
  });

  test('dev keeps config.json in the working directory', () => {
    expect(resolvePaths({ isPackaged: false, userData, cwd })).toEqual({
      configFile: join(cwd, 'config.json'),
      tempDir: join(userData, 'temp_prints'),
      logFile: join(userData, 'logs', 'app.log'),
    });
  });
});
