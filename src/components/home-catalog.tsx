'use client';

import {BsChevronRight} from '@/components/ui/store-icons';
import {ChevronDown, X} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useCallback, useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {CatalogGroups, CategoryAction, CategoryPhoto} from './catalog-groups';
import {rememberHomeTree} from '@/lib/catalog-cache';
import type {StoreLocale} from '@/i18n/routing';
import type {CatalogBranch} from '@/lib/catalog-query';
import {CatalogDialog} from './catalog-dialog';
import './home-catalog.css';

function DepartmentPanel({department, id, onClose}: {department: CatalogBranch; id: string; onClose: () => void}) {
  const t = useTranslations('Catalog');
  return <section id={id} aria-label={department.name} className="department-panel">
    <div className="department-feature">
      <div className="department-title">
        <h2>{department.name}</h2>
        <p className="catalog-total">{t('products', {count: department.productCount})}</p>
      </div>
      <button type="button" onClick={onClose} aria-label={t('closePanel')} className="department-close">
        <X aria-hidden="true" size={17} />
      </button>
      <CategoryPhoto node={department} width={240} height={240} />
      <CategoryAction node={department} />
    </div>
    <div className="department-groups"><CatalogGroups department={department} /></div>
  </section>;
}

export function HomeCatalog({locale, categories, readAt, children}: {
  locale: StoreLocale; categories: CatalogBranch[]; readAt?: number; children: ReactNode;
}) {
  useEffect(() => {
    if (readAt !== undefined) rememberHomeTree(locale, categories, readAt);
  }, [locale, categories, readAt]);
  const t = useTranslations('CatalogDialog');
  const directory = useTranslations('Directory');
  const [showDepartments, setShowDepartments] = useState(false);
  const departments = categories.length === 1 && categories[0].children.length ? categories[0].children : categories;
  const [active, setActive] = useState<string | null>(null);
  const departmentsOpen = showDepartments || active !== null;
  const wrapper = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const listId = useId();
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  useEffect(() => cancelHover, [cancelHover]);

  function show(department: CatalogBranch, button: HTMLButtonElement) {
    cancelHover();
    opener.current = button;
    setActive(department.href);
  }

  const dismiss = useCallback(() => {
    cancelHover();
    opener.current?.focus();
    setActive(null);
  }, [cancelHover]);

  useEffect(() => {
    if (!active) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') dismiss();
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setActive(null);
    }
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', outside);
    };
  }, [active, dismiss]);

  return <div ref={wrapper}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && !event.currentTarget.contains(document.activeElement)) setActive(null);
    }}
    onBlur={event => {
      // Opening a department makes the previously focused promotion inert.
      if (!event.relatedTarget && event.target.closest('.department-promotions[inert]')) return;
      if (!event.currentTarget.contains(event.relatedTarget)) setActive(null);
    }}
    className="home-catalog">
    <nav aria-label={t('title')} className="department-rail">
      <div className="department-toolbar" onFocus={() => {cancelHover(); setActive(null);}}>
        <CatalogDialog label={t('title')} className="department-catalog" />
        {departments.length > 0 && <button type="button" className="grid size-control shrink-0 place-items-center rounded-md border border-control-border md:hidden"
          aria-label={directory('departments')} title={directory('departments')} aria-expanded={departmentsOpen} aria-controls={listId}
          onClick={() => {setShowDepartments(!departmentsOpen); setActive(null);}}>
          <ChevronDown aria-hidden="true" className={departmentsOpen ? 'rotate-180' : ''} />
        </button>}
      </div>
      {departments.length > 0 && <ul id={listId} className="department-list" data-expanded={departmentsOpen}>
        {departments.map(department => {
          const expanded = active === department.href;
          return <li key={department.href} className="department-item">
            <button type="button" aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
              onPointerEnter={event => {
                if (event.pointerType !== 'mouse' || document.getElementById(panelId)?.contains(document.activeElement)) return;
                const button = event.currentTarget;
                cancelHover();
                hoverTimer.current = setTimeout(() => show(department, button), 160);
              }}
              onPointerLeave={cancelHover}
              onFocus={event => show(department, event.currentTarget)}
              onClick={event => show(department, event.currentTarget)}
              className="department-trigger">
              <span>{department.name}</span><BsChevronRight aria-hidden="true" size={20} />
            </button>
            {expanded && <DepartmentPanel key={department.href} id={panelId} department={department} onClose={dismiss} />}
          </li>;
        })}
      </ul>}
    </nav>
    <div inert={Boolean(active)} className="department-promotions">{children}</div>
  </div>;
}
