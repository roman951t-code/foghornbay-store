'use client';

import {useState} from 'react';
import {useTranslations} from 'next-intl';
import {FiShoppingCart, FiTrash2} from '@/components/ui/store-icons';
import {RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/loading';
import {Dialog, DialogTrigger} from '@/components/ui/dialog';
import {formatMoney} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import type {CardData} from '@/lib/catalog-query';
import {FindSimilarLink} from './find-similar-link';
import {ProductDialog} from './product-dialog';
import {QuantityOffer} from './quantity-offer';
import {useProductCart} from './use-product-cart';
import './variant-picker.css';

type Props = {product: CardData; locale: StoreLocale};

export function CardPurchase({product, locale}: Props) {
  const t = useTranslations('ProductCard');
  const cart = useProductCart();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const members = product.variants.filter(v => cart.contains(v.id));
  const options = product.variants.filter(v => cart.contains(v.id) || (v.available && v.price));
  const chosen = options.find(v => v.id === selection);
  // A direct remove must identify exactly one SKU. Otherwise the customer chooses.
  const direct = options.length === 1 ? options[0] : undefined;
  const inCart = Boolean(direct && cart.contains(direct.id));
  const dialogItem = chosen ?? (members.length === 1 ? members[0] : undefined);
  const dialogRemove = Boolean(dialogItem && cart.contains(dialogItem.id));
  const DirectIcon = inCart ? FiTrash2 : FiShoppingCart;
  const PickerIcon = dialogRemove ? FiTrash2 : FiShoppingCart;
  const busy = Boolean(cart.pending);
  const loading = cart.membership === 'loading';
  const failed = cart.membership === 'failed';
  const error = cart.feedback && !['added', 'already', 'updated', 'removed'].includes(cart.feedback);
  const chooseLabel = t('choose', {name: product.name});
  const directLabel = direct ? t(inCart ? 'removeNamed' : 'add', {name: product.name + ' · ' + direct.sku}) : '';
  const pickerLabel = dialogRemove && dialogItem ? t('removeNamed', {name: product.name + ' · ' + dialogItem.sku}) : chooseLabel;
  async function submit(id: string) {
    if (await cart.change(id, !cart.contains(id), product.variants.find(variant => variant.id === id))) setOpen(false);
  }
  return <div className="absolute inset-x-2 top-2 z-10 flex flex-col items-start gap-1 pointer-events-none">
    <div className="flex w-full flex-wrap items-start gap-1">
      {!product.inStock && !members.length ? <FindSimilarLink categoryHref={product.categoryHref} cardName={product.name} />
        : failed ? <button type="button" className="card-control relative pointer-events-auto" aria-label={t('retryCart')} title={t('retryCart')} onClick={() => void cart.reload()}><RefreshCw aria-hidden="true" /></button>
        : direct ? <button type="button" className="card-control card-cart-action" disabled={busy || loading} aria-busy={busy} aria-label={directLabel} aria-pressed={inCart} onClick={() => void submit(direct.id)}>
          {busy ? <Spinner /> : <DirectIcon aria-hidden="true" />}<span className="card-action-caption" aria-hidden="true">{t(cart.pending ?? (inCart ? 'remove' : 'confirm'))}</span></button>
        : !options.length && <button type="button" className="card-control card-cart-action" disabled
          aria-label={t('unpriced')}><FiShoppingCart aria-hidden="true" /></button>}
      {!failed && options.length > 1 && <Dialog open={open} onOpenChange={next => {
        setOpen(next);
        if (next) cart.clearFeedback();
      }}>
        <DialogTrigger asChild><button type="button" className="card-control card-cart-action" disabled={busy || loading}
          aria-pressed={members.length > 0} aria-label={pickerLabel}><PickerIcon aria-hidden="true" />
          <span className="card-action-caption" aria-hidden="true">{dialogRemove ? t('remove') : t('confirm')}</span></button></DialogTrigger>
        <ProductDialog title={chooseLabel} closeLabel={t('close')} className="variant-picker"
          label={t('variant')} image={product.images[0]} name={product.name}>
          <fieldset disabled={busy}>
            <legend className="sr-only">{t('variant')}</legend>
            {product.variants.map(v => <label key={v.id} className="variant-option">
              <input type="radio" name="sku" value={v.id} checked={dialogItem?.id === v.id}
                disabled={!cart.contains(v.id) && (!v.available || !v.price)}
                onChange={() => {setSelection(v.id); cart.clearFeedback();}} />
              <span className="variant-name">{v.label || v.sku}
                {v.label && <small>{v.sku}</small>}</span>
              <span className="variant-price">{cart.contains(v.id) ? t('already') : !v.available ? t('soldOut')
                : v.price ? formatMoney(locale, v.price) : t('unpriced')}</span>
              {v.quantityPrice && !cart.contains(v.id) && <QuantityOffer price={formatMoney(locale, v.quantityPrice)} />}
            </label>)}
          </fieldset>
          <Button className="variant-submit" aria-busy={busy} variant={dialogRemove ? 'outline' : 'default'} disabled={!dialogItem || busy}
            onClick={() => { if (dialogItem) void submit(dialogItem.id); }}>
            <PickerIcon aria-hidden="true" size={18} />
            {t(cart.pending ?? (dialogRemove ? 'remove' : 'confirm'))}
          </Button>
          <p role="status" className="mt-2 text-sm empty:hidden">{cart.feedback && t(cart.feedback)}</p>
        </ProductDialog>
      </Dialog>}
    </div>
    <span role="status" aria-live="polite" className={error && !open ? 'card-notice' : 'sr-only'}>
      {!open && (cart.pending ? t(cart.pending) : cart.feedback ? t(cart.feedback) : '')}
    </span>
  </div>;
}
