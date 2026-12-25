export const cabinetPageSizes = [8, 10, 12, 16, 20, 24, 32, 40, 50] as const;
export function cabinetPageSize(value: unknown, fallback: number) {
  const size = typeof value === 'string' ? Number(value) : value;
  return cabinetPageSizes.find(option => option === size) ?? fallback;
}
