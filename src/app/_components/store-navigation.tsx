import 'server-only';
import {cache} from 'react';
import {getLocale, getTranslations} from 'next-intl/server';
import {FiFileText, FiHelpCircle, FiInfo, FiRefreshCcw, FiShield, FiTruck, MdGavel} from '@/components/ui/store-icons';
import {BookOpen} from 'lucide-react';
import {Link} from '@/i18n/navigation';
import {isHostedBuild} from '@/env/server';
import {storeLocale, type StoreLocale} from '@/i18n/routing';
import {getDatabase} from '@/server/db';
import {listInformationPages} from '@/server/content/public-content';
import {SidebarGroup} from '@/components/sidebar-group';
import {DialogClose} from '@/components/ui/dialog';

const readPageLinks = cache(async (locale: StoreLocale) => {
  if (isHostedBuild()) return [];
  // The store shell also renders when the catalog database is unavailable.
  try { return await listInformationPages(getDatabase(), locale); }
  catch { return []; }
});

export async function StoreNavigation({inDialog = false}: {inDialog?: boolean}) {
  const t = await getTranslations('Store');
  const locale = storeLocale(await getLocale());
  const pages = await readPageLinks(locale);
  if (inDialog) return <SidebarNavigation pages={pages} />;
  const policies = ['public-offer', 'terms', 'privacy-policy', 'cookie-policy'];
  const articleLink = (page: {title: string; slug: string}) => ({label: page.title, href: '/' + page.slug});
  const groups = [
    {title: 'shop', links: [{label: t('home'), href: '/'}, {label: t('catalog'), href: '/catalog'}]},
    {title: 'help', links: [{label: t('demo'), href: '/demo'},
      ...pages.filter(page => !policies.includes(page.slug)).map(articleLink)]},
    {title: 'policies', links: pages.filter(page => policies.includes(page.slug)).map(articleLink)}
  ] as const;
  const quickLinks = [
    ...groups[0].links,
    ...pages.filter(page => page.slug === 'shipping-terms' || page.slug === 'return-refund')
      .map(page => ({href: '/' + page.slug, label: t(page.slug === 'shipping-terms' ? 'delivery' : 'returns')}))
  ];
  const remaining = [...groups[1].links, ...groups[2].links].filter(link => !quickLinks.some(quick => quick.href === link.href));
  const linkStyle = 'inline-flex min-h-control min-w-control max-w-full items-center rounded px-1 font-medium text-foreground underline-offset-4 hover:underline';
  const item = (link: {href: string; label: string}) =>
    <li key={link.href}><Link className={linkStyle} href={link.href}>{link.label}</Link></li>;
  return <nav aria-label={t('footerNav')}>
    <div className="footer-compact lg:hidden">
      <ul className="grid grid-cols-2 gap-x-2 min-[536px]:grid-cols-[repeat(4,auto)] min-[536px]:justify-between">{quickLinks.map(item)}</ul>
      <details>
        <summary className="min-h-11 content-center rounded px-1 font-medium">{t('moreLinks')}</summary>
        <ul className="grid gap-x-4 min-[24rem]:grid-cols-2">{remaining.map(item)}</ul>
      </details>
    </div>
    <div className="hidden gap-x-5 lg:grid lg:grid-cols-[minmax(6rem,0.6fr)_1.2fr_1fr] xl:gap-x-8">
      {groups.filter(group => group.links.length).map(group => <div key={group.title}>
        <h2 className="px-1 text-sm font-semibold text-muted-foreground">{t(group.title)}</h2>
        <ul className="mt-1">{group.links.map(item)}</ul>
      </div>)}
    </div>
  </nav>;
}

const information = ['about-us', 'public-offer', 'faq'];
const customer = ['shipping-terms', 'guarantee', 'return-refund', 'terms', 'privacy-policy', 'cookie-policy'];
const icons = new Map([
  ['about-us', FiInfo], ['public-offer', FiFileText], ['faq', FiHelpCircle], ['shipping-terms', FiTruck],
  ['guarantee', FiShield], ['return-refund', FiRefreshCcw], ['terms', MdGavel]
]);

async function SidebarNavigation({pages}: {pages: {slug: string; title: string}[]}) {
  const t = await getTranslations('Sidebar');
  const store = await getTranslations('Store');
  const published = new Map(pages.map(page => [page.slug, page]));
  function item(slug: string) {
    const page = published.get(slug);
    if (!page) return null;
    const Icon = icons.get(slug) ?? FiFileText;
    return <li key={slug}><DialogClose asChild><Link href={'/' + slug}><Icon aria-hidden="true" />{page.title}</Link></DialogClose></li>;
  }
  const others = pages.filter(p => !information.includes(p.slug) && !customer.includes(p.slug));
  return <nav aria-label={store('menu')}>
    <SidebarGroup title={t('information')}>
      {information.map(item)}{others.map(p => item(p.slug))}
      <li><DialogClose asChild><Link href="/demo"><BookOpen aria-hidden="true" />{store('demo')}</Link></DialogClose></li>
    </SidebarGroup>
    {customer.some(slug => published.has(slug)) && <SidebarGroup title={t('customers')}>{customer.map(item)}</SidebarGroup>}
  </nav>;
}
