'use client';

import {FaShare} from '@/components/ui/store-icons';
import {Check, Link2, Share2} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog, DialogTrigger} from '@/components/ui/dialog';
import {useToast} from '@/components/ui/toast';
import {ProductDialog} from './product-dialog';

export function ProductShare({name, sku, image}: {name: string; sku?: string; image?: {url: string; alt: string}}) {
  const t = useTranslations('ProductDetail');
  const card = useTranslations('ProductCard');
  const toast = useToast();
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState<'copied' | 'manualCopy' | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const copy = useRef<HTMLButtonElement>(null);
  function toggle(open: boolean) {
    setNotice(null);
    if (!open) { setLink(''); return; }
    const url = new URL(window.location.pathname, window.location.origin);
    if (sku) url.searchParams.set('sku', sku);
    setLink(url.href);
  }
  function selectLink() {
    field.current?.focus();
    field.current?.select();
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setNotice('copied');
      toast('success', t('copied'), 'inline');
    } catch {
      selectLink();
      setNotice('manualCopy');
      toast('info', t('manualCopy'), 'inline');
    }
  }
  async function share() {
    try {
      await navigator.share({title: name, url: link});
      toggle(false);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      toast('info', t('manualCopy'), 'inline');
      selectLink();
      setNotice('manualCopy');
    }
  }
  return <Dialog open={Boolean(link)} onOpenChange={toggle}>
    <DialogTrigger asChild><button type="button" className="detail-share" aria-label={t('share')} title={t('share')}>
      <FaShare aria-hidden="true" />
    </button></DialogTrigger>
    <ProductDialog title={t('share')} label={t('share')} name={name} image={image}
      closeLabel={card('close')} className="share-product" onOpenAutoFocus={event => {
        event.preventDefault(); copy.current?.focus();
      }}>
      <label className="share-link">{t('productLink')}
        <span className="relative"><Link2 size={18} aria-hidden="true" />
          <textarea ref={field} rows={3} value={link} readOnly onFocus={event => event.currentTarget.select()} />
        </span>
      </label>
      <div className="share-actions">
        <Button icon="copy" ref={copy} onClick={copyLink}>{t('copyLink')}</Button>
        {link && typeof navigator.share === 'function' && <Button variant="outline" onClick={share}>
          <Share2 size={18} aria-hidden="true" />{t('shareVia')}
        </Button>}
      </div>
      <p role="status" className="share-feedback">{notice === 'copied' && <Check size={18} aria-hidden="true" />}{notice && t(notice)}</p>
    </ProductDialog>
  </Dialog>;
}
