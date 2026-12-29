'use client';

import {useToast} from '@/components/ui/toast';

import {useEffect, useId, useRef, useState, type FormEvent, type RefObject} from 'react';
import {FiEdit2, FiTrash2, VscFeedback} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {changeProductReview, submitProductReview} from '@/app/actions/product-review';
import {useStoreSession} from '@/components/auth/session-provider';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import {useRouter} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import type {OwnReview} from '@/lib/reviews';
import {RatingStars} from './rating-stars';

type Props = {owner: string; productId: string; locale: StoreLocale; review: OwnReview | null; onDeleted?: () => void; fallbackFocus?: RefObject<HTMLElement | null>};
type Result = Awaited<ReturnType<typeof submitProductReview>>;

export function ProductReviewForm(props: Props) {
  const {session} = useStoreSession();
  if (session.status !== 'authenticated' || session.user.id !== props.owner) return null;
  return <div className={props.review ? 'review-tools' : 'review-actions'}><ReviewDialog {...props} />
    {props.review && <ReviewDialog {...props} removing />}</div>;
}

function ReviewDialog({owner, productId, locale, review, onDeleted, fallbackFocus, removing = false}: Props & {removing?: boolean}) {
  const t = useTranslations('Reviews');
  const c = useTranslations('ProductCard');
  const toast = useToast();
  const router = useRouter();
  const {refresh} = useStoreSession();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(review);
  const [rating, setRating] = useState(4.5);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Result | null>(null);
  const locked = useRef(false);
  const deleted = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const tipId = useId();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const showTip = !!review && !open && (hover || focused);
  useEffect(() => {
    if (!showTip) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape') { setHover(false); setFocused(false); }
    }
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [showTip]);
  const label = removing ? t('delete') : review ? t('edit') : c('leaveReview');
  const Icon = removing ? FiTrash2 : review ? FiEdit2 : VscFeedback;
  function toggle(value: boolean) {
    if (locked.current) return;
    if (value) { deleted.current = false; setOriginal(review); setRating(review?.rating ?? 4.5); setMessage(null); }
    setOpen(value);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    const data = new FormData(event.currentTarget);
    const fields = {rating, comment: String(data.get('comment') ?? ''), advantages: String(data.get('advantages') ?? ''),
      disadvantages: String(data.get('disadvantages') ?? '')};
    try {
      const result = original
        ? await changeProductReview(owner, original.id, original.updatedAt.toISOString(), removing ? null : fields)
        : await submitProductReview(owner, productId, {...fields, locale});
      setMessage(result);
      const success = result === 'reviewPosted' || result === 'reviewEdited' || result === 'reviewDeleted';
      toast(success ? 'success' : result === 'reviewFailed' ? 'error' : 'warning', c(result), 'inline');
      if (result === 'reviewSignIn') await refresh(true);
      if (['reviewPosted', 'reviewEdited', 'reviewDeleted', 'reviewChanged', 'reviewExists'].includes(result)) {
        setOpen(false);
        deleted.current = result === 'reviewDeleted';
        if (deleted.current) onDeleted?.();
        if (result === 'reviewChanged' || result === 'reviewExists') router.refresh();
      }
    } catch { setMessage('reviewFailed'); toast('error', c('reviewFailed'), 'inline'); }
    finally { locked.current = false; setBusy(false); }
  }
  const feedback = message && <p role="status" className="review-feedback">{c(message)}</p>;
  return <><Dialog open={open} onOpenChange={toggle}>
    {review ? <span className="review-icon-wrap" onPointerEnter={e => { if (e.pointerType !== 'touch') setHover(true); }}
      onPointerLeave={() => setHover(false)}>
      <DialogTrigger asChild><Button ref={trigger} variant="icon" aria-label={label} aria-describedby={showTip ? tipId : undefined}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
        <Icon aria-hidden="true" size={20} /></Button></DialogTrigger>
      {showTip && <span id={tipId} role="tooltip" className="review-tip"><span>{label}</span></span>}
    </span> : <DialogTrigger asChild><Button variant="outline"><Icon aria-hidden="true" size={16} />{label}</Button></DialogTrigger>}
    <DialogContent onCloseAutoFocus={event => {
      // A removed history card has no trigger to restore focus to.
      if (removing && fallbackFocus?.current && (deleted.current || !trigger.current?.isConnected)) {
        event.preventDefault();
        fallbackFocus.current.focus();
      }
    }} title={removing ? t('delete') : original ? t('edit') : c('leaveReview')} closeLabel={t('close')}
      className={removing ? 'w-[calc(100%-1.5rem)]' : 'w-[calc(100%-1.5rem)] max-w-2xl'}>
      <form onSubmit={submit} className="review-form">
        {removing ? <p>{t('confirm')}</p> : <>
          <label className="review-rating"><span>{c('yourRating')}<select name="rating" value={rating} onChange={e => setRating(Number(e.target.value))}>
            {Array.from({length: 9}, (_, i) => 1 + i / 2).map(n => <option key={n} value={n}>{new Intl.NumberFormat(locale).format(n)} / 5</option>)}
          </select></span><RatingStars rating={rating} /></label>
          {(['advantages', 'disadvantages', 'comment'] as const).map(key => <label className="review-field" key={key}>
            {c(key === 'comment' ? 'reviewComment' : key)}<textarea name={key} defaultValue={original?.[key] ?? ''}
              rows={key === 'comment' ? 3 : 2} required={key === 'comment'} minLength={key === 'comment' ? 5 : undefined} maxLength={key === 'comment' ? 500 : 200} />
          </label>)}
        </>}
        {feedback}
        <div className="review-actions">{removing && <Button variant="cancel" disabled={busy} onClick={() => toggle(false)}>{t('cancel')}</Button>}
          <Button icon={removing ? 'delete' : original ? 'save' : 'send'} type="submit" disabled={busy} aria-busy={busy}>{busy ? t('saving') : removing ? t('delete') : original ? t('save') : c('postReview')}</Button></div>
      </form>
    </DialogContent></Dialog>{!open && feedback}</>;
}
