// B642: whether a web view build carries the flight recorder - dev (`vite` serve, `pnpm tauri dev`)
// and a build with MIZAR_FLIGHT_RECORDER=1 (his `pnpm build:exe`); a public installer's build never.
// vite.config.ts reads it for the `__FLIGHT_RECORDER__` define.
export function flightRecorderOn(command, env = process.env) {
  return command === "serve" || env.MIZAR_FLIGHT_RECORDER === "1";
}
