/** Installed frames and ordinary animation effects never opt a user into walking. */
export function officeWalking(reducedMotion: boolean, enabled = false): boolean {
  return enabled === true && !reducedMotion;
}
