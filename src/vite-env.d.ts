/// <reference types="vite/client" />

// s700: build stamp baked by vite define (see vite.config.ts) — shown in AppBar.
declare const __BUILD_DATE__: string;
declare const __GIT_HASH__: string;
declare const __FLIGHT_RECORDER__: boolean;
// T1751 item 7: the branch the build was made on - what freshness is measured against.
declare const __GIT_BRANCH__: string;
// T1856 row 9: package.json `version`, shown in the build stamp.
declare const __APP_VERSION__: string;

declare module "*.css";
declare module "*.svg" {
  const src: string;
  export default src;
}
declare module "@fontsource/instrument-serif";
declare module "@fontsource-variable/jetbrains-mono";
