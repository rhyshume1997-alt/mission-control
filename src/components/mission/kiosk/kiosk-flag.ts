// Compile-time switch for the screenshot fixture. vite.config.ts defines __MC_KIOSK_FIXTURE__ as true only for the
// dev server (`vite dev`); every build defines it false, so the guarded dynamic import in kiosk-page.tsx is removed
// and the fixture module is not in any production chunk. A build run with NODE_ENV=development is still a build.
declare global {
  const __MC_KIOSK_FIXTURE__: boolean;
}
export {};
