'use client';

import {TbCategory2} from '@/components/ui/store-icons';
import {ChevronDown} from 'lucide-react';
import {useLocale, useTranslations} from 'next-intl';
import {useEffect, useRef, useState} from 'react';
import {Link} from '@/i18n/navigation';
import {onCatalogReturn} from '@/lib/catalog-return';
import {loadCatalogTree} from '@/lib/catalog-cache';
import type {StoreLocale} from '@/i18n/routing';
import type {CatalogBranch} from '@/lib/catalog-query';
import {CatalogGroups, CategoryAction, CategoryPhoto} from './catalog-groups';
import {ButtonIcon, Button} from './ui/button';
import {LoadingState, SkeletonRows} from './ui/loading';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from './ui/dialog';

function Branch({node}: {node: CatalogBranch}) {
  const t = useTranslations('CatalogDialog');
  const catalog = useTranslations('Catalog');
  return <li><details className="catalog-branch">
    <summary>
      <CategoryPhoto node={node} width={100} height={100} />
      <span className="catalog-summary">
        <span className="catalog-name">{node.name}
          <span className="catalog-count" aria-label={t('childCount', {count: node.children.length})}>
            {node.children.length}
          </span>
        </span>
        <span className="catalog-preview">{node.children.slice(0, 3).map(child => child.name).join(' • ')}</span>
      </span>
      <ChevronDown className="catalog-chevron" size={18} aria-hidden="true" />
    </summary>
    <div className="catalog-expanded">
      <CatalogGroups department={node} />
      <div className="catalog-branch-actions">
        <span className="catalog-total">{catalog('products', {count: node.productCount})}</span>
        <CategoryAction node={node} />
      </div>
    </div>
  </details></li>;
}

export function CatalogDialog({label, className, plain = false}: {label: string; className?: string; plain?: boolean}) {
  const locale = useLocale() as StoreLocale;
  const t = useTranslations('CatalogDialog');
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<CatalogBranch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const container = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      try {
        const data = await loadCatalogTree(locale, controller.signal);
        if (!controller.signal.aborted) setTree(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [open, locale, attempt]);

  useEffect(() => {
    if (open) return onCatalogReturn(() => {
      setTree(null);
      setFailed(false);
      setAttempt(value=>value+1);
    });
  }, [open]);

  function toggle(value: boolean) {
    setTree(null);
    setFailed(false);
    setOpen(value);
  }

  const root = tree?.length === 1 && tree[0].children.length ? tree[0] : null;
  return <Dialog open={open} onOpenChange={toggle}>
    <DialogTrigger asChild>
      {plain ? <button type="button" className={className}><ButtonIcon action="catalog" />{label}</button> :
        <Button className={className}>
          <TbCategory2 className="size-5" aria-hidden="true" />{label}
        </Button>}
    </DialogTrigger>
    <DialogContent title={t('title')} closeLabel={t('close')} className="catalog-modal"
      overlayClassName="bg-black/35 dark:bg-black/55" bodyClassName="catalog-body"
      headerAction={<Button icon="collapse" className="catalog-collapse" variant="outline" disabled={!tree?.length}
        onClick={() => container.current?.querySelectorAll('details[open]').forEach(row => row.removeAttribute('open'))}>
        {t('collapse')}
      </Button>}
      footer={<div className="catalog-footer">
        <DialogClose asChild><Link href="/catalog">{t('viewAll')}</Link></DialogClose>
        {root && <DialogClose asChild><Link href={root.href}>{t('viewBranch', {name: root.name})}</Link></DialogClose>}
        <DialogClose asChild><Button icon="cancel" variant="outline">{t('dismiss')}</Button></DialogClose>
      </div>}>
      {failed ? <div className="catalog-state"><p role="alert">{t('unavailable')}</p>
        <Button icon="retry" className="mt-3" onClick={() => {setFailed(false); setAttempt(n => n + 1);}}>{t('retry')}</Button>
      </div> : tree === null ? <div className="catalog-state">
        <LoadingState label={t('loading')}><SkeletonRows count={5} /></LoadingState>
      </div> :
        tree.length === 0 ? <p className="catalog-state">{t('empty')}</p> :
        <ul className="catalog-tree" ref={container} onClick={event => {
          if (event.target instanceof Element && event.target.closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            toggle(false);
          }
        }}>
          {(root?.children ?? tree).map(node => <Branch key={node.href} node={node} />)}
        </ul>}
    </DialogContent>
  </Dialog>;
}
