'use client';

import {useToast} from '@/components/ui/toast';

import {FiTrash2} from '@/components/ui/store-icons';
import {PackageX, Share2} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {onCatalogReturn} from '@/lib/catalog-return';
import {useEffect, useRef, useState} from 'react';
import {guestWindow, savedBatchSize, wishlistSelections, type SavedRank} from '@/lib/wishlist-pages';
import {readGuestRanks, readSavedLinks, readSavedPage} from '@/app/actions/wishlist';
import {useStoreSession} from '@/components/auth/session-provider';
import {AccountNavigation} from '@/components/account/account-navigation';
import {CabinetEmpty} from '@/components/account/cabinet-empty';
import {CabinetSelect} from '@/components/account/cabinet-select';
import {CabinetPagination} from '@/components/account/cabinet-pagination';
import {ButtonIcon, Button, buttonVariants} from '@/components/ui/button';
import {LoadingState, SkeletonCards, Spinner} from '@/components/ui/loading';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import {Link, getPathname, useRouter} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import type {CatalogQuery} from '@/lib/catalog-query';
import {ProductCard} from './product-card';
import {useWishlist} from './wishlist-provider';
import '../account/cabinet-collections.css';

type Props = {locale: StoreLocale; page: number; size: number; sort: CatalogQuery['sort']};
type SavedPage = Awaited<ReturnType<typeof readSavedPage>>;

export function WishlistContent(props: Props) {
  const t = useTranslations('Wishlist');
  const {session} = useStoreSession();
  const {membership, retry} = useWishlist();
  const user = session.status === 'authenticated' ? session.user.id : null;
  const focus = useRef<string | null>(null);
  useEffect(() => {
    if (typeof membership === 'string' || !focus.current || membership.has(focus.current)) return;
    focus.current = null;
    if (document.activeElement === document.body) document.getElementById('wishlist-title')?.focus({preventScroll: true});
  }, [membership]);
  return <article className="cabinet-collection" onFocusCapture={event => {
    focus.current = event.target.closest<HTMLElement>('[data-saved-id]')?.dataset.savedId ?? null;
  }}>
    <h1 id="wishlist-title" tabIndex={-1} className={user ? 'sr-only' : 'text-page-title font-semibold'}>{t('title')}</h1>
    {user && <AccountNavigation current="wishlist" />}
    {membership === 'loading' ? <LoadingState label={t('loading')}><SkeletonCards /></LoadingState>
      : membership === 'failed' ? <ReadFailure retry={() => void retry()} />
      : membership.size ? <SavedProducts key={JSON.stringify([user, props.locale])} {...props} user={user} membership={membership} />
      : <CabinetEmpty tab="wishlist" title={t('empty')}>
        <p>{t('emptyHelp')}</p>
        <Link className={buttonVariants()} href="/catalog"><ButtonIcon action="catalog" />{t('browse')}</Link>
      </CabinetEmpty>}
  </article>;
}

function SavedProducts({locale, page, size, sort, user, membership}: Props & {user: string | null; membership: ReadonlySet<string>}) {
  const t = useTranslations('Wishlist');
  const list = useTranslations('Listing');
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{key: string; result: SavedPage | null} | null>(null);
  // Membership can stay identical while prices, stock and sort order have changed.
  useEffect(() => onCatalogReturn(() => setAttempt(value => value + 1)), []);
  const ids = [...membership].sort().join(',');
  const key = [ids, page, size, sort, attempt].join('|');
  useEffect(() => {
    let active = true;
    async function load() {
      const entries = user ? [] : ids.split(',');
      if (entries.length <= savedBatchSize) {
        return readSavedPage(locale, entries, user, page, size, sort);
      }
      const ranks: SavedRank[] = [];
      for (let i = 0; i < entries.length; i += savedBatchSize) {
        if (!active) return null;
        ranks.push(...await readGuestRanks(locale, entries.slice(i, i + savedBatchSize)));
      }
      if (!active) return null;
      const window = guestWindow(entries, ranks, page, size, sort);
      const selected = await readSavedPage(locale, window.ids, null, 1, size, sort);
      return {...selected, page: window.page, pages: window.pages, slugs: window.slugs};
    }
    void load().then(
      result => {if (active) setState({key, result});},
      () => {if (active) setState({key, result: null});}
    );
    return () => {active = false;};
  }, [locale, user, ids, page, size, sort, attempt, key]);
  const result = state?.key === key ? state.result : undefined;
  return <>
    <div className="wishlist-toolbar"><p role="status">{t('count', {count: membership.size})}</p><div>
      <CabinetSelect aria-label={list('sort')} aria-busy={result === undefined} value={sort} onChange={e => router.push('/wishlist?sort=' + e.target.value + '&perPage=' + size, {scroll: false})}>
        {(['newest','price-desc','price-asc'] as const).map(value => <option key={value} value={value}>{list(value)}</option>)}</CabinetSelect>
      <WishlistActions locale={locale} user={user} slugs={result?.slugs ?? []} />
    </div></div>
    {result === undefined ? <LoadingState label={t('loading')}><SkeletonCards count={Math.min(membership.size, size, 6)} /></LoadingState>
      : result === null ? <ReadFailure retry={() => setAttempt(n => n + 1)} /> : <>
      <ul className="cabinet-products">{result.cards.map(product => <li key={product.id} data-saved-id={product.id}>
        <ProductCard product={product} locale={locale} /></li>)}
        {result.missing.map(id => <li key={id} data-saved-id={id}><UnavailableProduct id={id} /></li>)}</ul>
      <CabinetPagination label={list('pagination')} page={result.page} pages={result.pages} size={size} />
    </>}
  </>;
}

function WishlistActions({locale, slugs, user}: {locale: StoreLocale; slugs: string[]; user: string | null}) {
  const t = useTranslations('Wishlist');
  const reviews = useTranslations('Reviews');
  const {clear} = useWishlist();
  const toast = useToast();
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [links, setLinks] = useState<{selections: string[]; products: string} | null>(null);
  const shareVersion = useRef(0);
  async function share(open: boolean) {
    const version = ++shareVersion.current;
    setFeedback('');
    setLinks(null);
    if (!open) return;
    try {
      // Extra link windows are only needed when the owner opens the sharing dialog.
      const all = [...slugs];
      let batch = slugs;
      while (user && batch.length === savedBatchSize) {
        batch = await readSavedLinks(user, locale, batch.at(-1)!);
        if (shareVersion.current !== version) return;
        all.push(...batch);
      }
      const absolute = (href: string) => new URL(getPathname({locale, href}), window.location.origin).href;
      setLinks({
        selections: wishlistSelections(all).map(group => absolute('/wishlist') + '?shared=' + group),
        products: all.map(slug => absolute('/p/' + slug)).join('\n')
      });
    } catch {if (shareVersion.current === version) setFeedback(t('shareFailed'));}
  }
  return <>
    <Dialog onOpenChange={open => void share(open)}>
      <DialogTrigger asChild><Button variant="icon" className="wishlist-icon wishlist-share" aria-label={t('share')} title={t('share')} disabled={!slugs.length}><Share2 aria-hidden="true" /></Button></DialogTrigger>
      <DialogContent title={t('share')} closeLabel={reviews('close')}><div className="wishlist-action-body">
        {links && <>
          {links.selections.length > 1 && <p>{t('moreLinks')}</p>}
          {links.selections.map((url, index) => <div className="wishlist-selection" key={url}>
            <label>{t('shareLink')}{links.selections.length > 1 && ' ' + (index + 1)}
              <textarea readOnly value={url} onFocus={e => e.currentTarget.select()} />
            </label>
            <Button icon="copy" onClick={async () => {
              try {await navigator.clipboard.writeText(url); setFeedback(t('copied')); toast('success', t('copied'), 'inline');}
              catch {setFeedback(t('manualCopy')); toast('info', t('manualCopy'), 'inline');}
            }}>{t('copy')}</Button>
          </div>)}
          <details><summary className="cursor-pointer text-store-link">{t('publicLinks')}</summary>
            <textarea readOnly aria-label={t('publicLinks')} value={links.products} />
          </details>
        </>}
        <p role="status">{feedback || (!links && <><Spinner /> {t('loading')}</>)}</p>
      </div></DialogContent>
    </Dialog>
    <Dialog open={clearing} onOpenChange={open => {if (!busy) {setFeedback(''); setClearing(open);}}}>
      <DialogTrigger asChild><Button variant="icon" className="wishlist-icon" aria-label={t('clear')} title={t('clear')}><FiTrash2 aria-hidden="true" /></Button></DialogTrigger>
      <DialogContent title={t('clear')} closeLabel={reviews('close')} role="alertdialog" descriptionId="wishlist-clear-description">
        <div className="wishlist-action-body"><p id="wishlist-clear-description">{t('clearPrompt')}</p>
          <div><DialogClose asChild><Button variant="cancel" disabled={busy}>{reviews('cancel')}</Button></DialogClose>
            <Button icon="delete" disabled={busy} aria-busy={busy} onClick={async () => {
              setBusy(true);
              try {await clear(); setClearing(false); requestAnimationFrame(() => document.getElementById('wishlist-title')?.focus());}
              catch {setFeedback(t('clearFailed')); toast('error', t('clearFailed'), 'inline');}
              finally {setBusy(false);}
            }}>{t('clear')}</Button></div><p role="status">{feedback}</p>
        </div></DialogContent>
    </Dialog>
  </>;
}

function ReadFailure({retry}: {retry: () => void}) {
  const t = useTranslations('Wishlist');
  return <div className="grid justify-items-start gap-3 py-6">
    <p role="alert">{t('failed')}</p><Button icon="retry" variant="outline" onClick={retry}>{t('retry')}</Button>
  </div>;
}

function UnavailableProduct({id}: {id: string}) {
  const t = useTranslations('Wishlist');
  const {change} = useWishlist();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function remove() {
    setBusy(true);
    setFailed(false);
    try { await change(id, false); }
    catch { setFailed(true); toast('error', t('removeFailed'), 'inline'); }
    finally { setBusy(false); }
  }
  return <div className="grid h-full content-center justify-items-center gap-3 rounded-lg border bg-surface p-5 text-center">
    <PackageX aria-hidden="true" className="size-6 text-muted-foreground" />
    <p>{t('unavailable')}</p>
    <Button icon="delete" variant="outline" onClick={remove} disabled={busy} aria-busy={busy}>{t('remove')}</Button>
    {failed && <p role="alert">{t('removeFailed')}</p>}
  </div>;
}
