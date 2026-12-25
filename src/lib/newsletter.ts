export type NewsletterState = {email: string; verified: boolean; subscribed: boolean};
export type NewsletterVerification =
  | {status: 'sent' | 'verified' | 'invalid' | 'expired' | 'attempts' | 'unavailable'}
  | {status: 'wait'; seconds: number};

export const newsletterCodePurpose = 'newsletter-verification';
export const newsletterChallengeId = (owner: string) => 'newsletter:' + owner;
