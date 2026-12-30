'use client';

import {useRef, useState} from 'react';
import type {Money} from '@/lib/pricing/money';
import type {CartFeedback} from '@/lib/cart';
import {useCartMembership} from './product-cart-provider';

export function useProductCart() {
  const {membership, setQuantity, reload} = useCartMembership();
  const [feedback, setFeedback] = useState<CartFeedback | null>(null);
  const [pending, setPending] = useState<'adding' | 'removing' | null>(null);
  const locked = useRef(false);
  async function change(variantId: string, present: boolean, offer?: {price: Money | null; regular: Money | null}) {
    if (locked.current || typeof membership === 'string') return;
    locked.current = true;
    setPending(present ? 'adding' : 'removing');
    setFeedback(null);
    try {
      const result = await setQuantity(variantId, present ? 'add' : 0, offer?.price ? {price: offer.price, regular: offer.regular} : undefined);
      setFeedback(result);
      return result === 'added' || result === 'already' || result === 'removed';
    } finally {
      locked.current = false;
      setPending(null);
    }
  }
  return {membership, contains: (id: string) => typeof membership !== 'string' && membership.has(id),
    change, pending, feedback, clearFeedback: () => setFeedback(null), reload};
}
