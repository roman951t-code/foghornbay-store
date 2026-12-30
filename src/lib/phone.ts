export const phoneFormat = /^\+[1-9]\d{7,14}$/;

export function normalizePhone(input: unknown) {
  if (typeof input !== 'string') return '';
  const digits = input.replace(/[\s()-]/g, '');
  if (/^0\d{9}$/.test(digits)) return '+38' + digits;
  if (/^380\d{9}$/.test(digits)) return '+' + digits;
  return digits;
}
