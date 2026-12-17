/**
 * Helpers shared by the stamp-hook and install-hook tests.
 */

/**
 * The variables a spawned program needs to start, copied from this process. `PATHEXT` and
 * `COMSPEC` let Windows programs find git. Nothing that carries git config (`GIT_CONFIG_COUNT`)
 * or a channel signal (Archon, Quay, cloud) is passed through, so the shell running the tests
 * never leaks into a case.
 */
export function startupEnv() {
  const env = {};
  const keep = ['PATH', 'Path', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA'];
  for (const key of keep) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** The values of every `key:` trailer line in a commit message, in order. */
export function trailers(message, key) {
  return message
    .split('\n')
    .filter((line) => line.startsWith(`${key}:`))
    .map((line) => line.slice(key.length + 1).trim());
}
