export {normalizePhone, phoneFormat} from '@/lib/phone';

export function internalEmail(email: string) {
  return /@(?:phone|demo)\.store\.invalid$/i.test(email);
}
