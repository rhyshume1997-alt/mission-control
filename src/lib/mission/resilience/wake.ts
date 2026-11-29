/** Wake on LAN is a future capability behind an explicit approval gate. This produces a plan only and builds no packet. */
export type WakePlan = { sent: false; startsWork: false; device: string; requires: string[]; statement: string };
export function planWake(device: string, gateOpen: boolean): WakePlan {
  const requires = ["The device's BIOS and network adapter must have Wake on LAN enabled by the owner.", "Mission Control must run on the same layer-2 network (a private subnet) as the device.", "Owner commissioning of the sender component, which does not exist in this release."];
  if (!gateOpen) requires.unshift("The wake gate must be opened by the owner.");
  return { sent: false, startsWork: false, device: device.slice(0, 60), requires, statement: "No packet was built or sent. This release contains no network sender." };
}
