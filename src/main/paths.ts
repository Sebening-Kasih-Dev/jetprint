import { join } from 'node:path';

export interface AppPaths {
  configFile: string;
  tempDir: string;
  logFile: string;
}

/** Di mode dev `config.json` ada di root repo (di-gitignore) supaya mudah disunting. */
export function resolvePaths(o: { isPackaged: boolean; userData: string; cwd: string }): AppPaths {
  return {
    configFile: join(o.isPackaged ? o.userData : o.cwd, 'config.json'),
    tempDir: join(o.userData, 'temp_prints'),
    logFile: join(o.userData, 'logs', 'app.log'),
  };
}
