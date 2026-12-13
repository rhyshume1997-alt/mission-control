import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Node reports synthetic mode bits on Windows. Give just the fixture path
// a POSIX mode. Test files run in separate processes and restore all bindings.
export function fixtureMode(path: string, mode: number | null) {
  const original = fs.statSync;
  Reflect.set(fs, "statSync", new Proxy(original, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      if (args[0] === path) {
        if (mode === null) throw new Error("Cannot read fixture permissions");
        result.mode = (result.mode & ~0o777) | mode;
      }
      return result;
    },
  }));
  syncBuiltinESMExports();
  return () => { Reflect.set(fs, "statSync", original); syncBuiltinESMExports(); };
}
