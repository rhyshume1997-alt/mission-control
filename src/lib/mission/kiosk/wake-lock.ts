/** Whether the Screen Wake Lock API can be used here, and what to tell the owner when it cannot. Pure. */

export type WakeSupport = { usable: boolean; reason: "ok" | "unsupported" | "insecure" };

export function wakeLockSupport(env: { hasApi: boolean; secureContext: boolean }): WakeSupport {
  if (!env.hasApi) return { usable: false, reason: "unsupported" };
  // Browsers expose the API only on HTTPS (or localhost); some builds still list it and then refuse.
  if (!env.secureContext) return { usable: false, reason: "insecure" };
  return { usable: true, reason: "ok" };
}

export type WakeStatus = "off" | "held" | "unsupported" | "insecure" | "refused";

export function wakeText(status: WakeStatus): string {
  switch (status) {
    case "held": return "Screen kept awake.";
    case "off": return "Off. The tablet's own screen timeout applies.";
    case "unsupported": return "This browser cannot keep the screen awake. Set the tablet's screen timeout to Never, or use Samsung's keep-awake in Developer options while charging.";
    case "insecure": return "Needs a secure (HTTPS) address, and this page is not on one. Open Mission Control by its HTTPS address, or set the tablet's screen timeout to Never.";
    case "refused": return "The browser refused (low battery or battery saver). Plug the tablet in, or set the screen timeout to Never.";
  }
}
