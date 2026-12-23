/** Unlimited quota is -1 on the wire; older servers sent Infinity, which JSON turned into null. */
export function isUnlimitedLimit(value: number | null | undefined): boolean {
  return value === null || value === undefined || value === -1 || value === Infinity;
}
