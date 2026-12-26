import {publicMetadata} from '@/lib/store-seo';
import {cache} from 'react';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {ShoppingProviders} from '@/components/store-document';
import {StoreHeader} from '@/components/store-header';
import {StoreShell} from '@/components/store-shell';
import {intentMode} from '@/env/intent';
import {hasBuildDatabase} from '@/env/server';
import {formatStoreDate} from '@/i18n/format';
import {Link} from '@/i18n/navigation';
import {routing} from '@/i18n/routing';
import {isInformationSlug} from '@/lib/information-pages';
import {contactEmail, contactHref} from '@/lib/store-contact';
import {getPublicPage, listInformationPages} from '@/server/content/public-content';
import {getDatabase} from '@/server/db';
import en from '../../../../../prisma/fixtures/demo/pages.en.json';
import uk from '../../../../../prisma/fixtures/demo/pages.uk.json';

export const revalidate = 60;
type Props = {params: Promise<{locale: string; slug: string}>};

export async function generateStaticParams({params: {locale}}: {params: {locale: string}}) {
  if (!hasLocale(routing.locales, locale) || !hasBuildDatabase()) return [];
  return (await listInformationPages(getDatabase(), locale)).map(({slug}) => ({slug}));
}

const readPage = cache(async (locale: string, slug: string) => {
  if (!hasLocale(routing.locales, locale) || !isInformationSlug(slug)) notFound();
  const page = await getPublicPage(getDatabase(), slug, locale);
  if (!page) notFound();
  // Update stock notices on existing databases without overwriting editorial changes.
  if (slug === 'privacy-policy' || slug === 'cookie-policy') {
    const t = await getTranslations({locale, namespace: 'Information'});
    for (const anchor of slug === 'privacy-policy' ? ['contact', 'retention', 'choices', 'services'] : ['storage']) {
      const section = page.sections.find(item => item.anchor === anchor);
      const original = {en, uk}[locale][slug].sections.find(item => item.anchor === anchor);
      if (!section || section.body !== original?.body) continue;
      if (anchor === 'storage') section.body += ' ' + t('motionStorage');
      else if (anchor === 'services') {
        if (intentMode() !== 'cloudflare') continue;
        section.body += ' ' + t('intentGuidance');
      }
      else if (anchor === 'choices') section.body = t('choicesGuidance');
      else section.body = anchor === 'contact' ? t('contactGuidance') : t('retentionGuidance');
      const day = anchor === 'services' ? 26 : anchor === 'choices' ? 24 : anchor === 'contact' ? 20 : 21;
      page.updatedAt = new Date(Math.max(page.updatedAt.getTime(), Date.UTC(2026, 11, day)));
    }
  }
  return page;
});

export async function generateMetadata({params}: Props) {
  const {locale, slug} = await params;
  const page = await readPage(locale, slug);
  if (!hasLocale(routing.locales, locale)) notFound();
  const path = '/' + slug;
  return publicMetadata(locale, path, {
    title: page.title, description: page.sections[0]?.body || page.title, alternate: page.hasAlternate ? path : null
  });
}

export default async function InformationPage({params}: Props) {
  const {locale, slug} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const page = await readPage(locale, slug);
  const t = await getTranslations('Information');
  const related = page.related.filter(link => isInformationSlug(link.slug));
  const contents = <ul className="mt-2">{page.sections.map(({anchor, heading}) => <li key={anchor}>
    <a className="inline-flex min-h-control items-center text-store-link underline-offset-4 hover:underline" href={'#' + anchor}>{heading}</a>
  </li>)}</ul>;
  // Keep the article, focus and open contents in place when the session resolves.
  const header = <ShoppingProviders locale={locale}>
    <StoreHeader alternateHref={page.hasAlternate ? '/' + slug : null} />
  </ShoppingProviders>;
  return <StoreShell header={header}>
    <article className="mx-auto max-w-6xl">
      <header className="mb-6">
        <h1 className="text-page-title leading-tight font-semibold">{page.title}</h1>
        <p className="mt-2 ps-4 text-sm text-muted-foreground">{t('updated')} <time dateTime={page.updatedAt.toISOString()}>{formatStoreDate(locale, page.updatedAt)}</time></p>
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,46rem)_minmax(14rem,1fr)] lg:gap-16">
        <nav aria-label={t('contents')} className="lg:col-start-2 lg:row-start-1">
          <details className="border-y lg:hidden"><summary className="min-h-control cursor-pointer content-center py-2 font-semibold">{t('contents')}</summary>{contents}</details>
          <div className="hidden border-s ps-6 lg:block"><h2 className="font-semibold">{t('contents')}</h2>{contents}</div>
        </nav>
        <div className="lg:col-start-1 lg:row-start-1">
          <ul className={slug === 'faq' ? 'list-disc space-y-6 ps-5 marker:text-muted-foreground' : 'list-none space-y-6'}>
            {page.sections.map(({anchor, heading, body}) => <li key={anchor}>
              <h2 id={anchor} tabIndex={-1} className="text-lg leading-snug font-semibold">{heading}</h2>
              <p className="mt-2 max-w-prose leading-relaxed whitespace-pre-line">{body}</p>
              {slug === 'privacy-policy' && anchor === 'contact' &&
                <a className="mt-2 inline-flex min-h-control max-w-full items-center text-store-link underline underline-offset-4" href={contactHref}>
                  <span className="wrap-anywhere">{contactEmail}</span>
                </a>}
            </li>)}
          </ul>
          {related.length > 0 && <nav aria-label={t('related')} className="mt-8 border-t pt-4">
            <h2 className="font-semibold">{t('related')}</h2>
            <ul className="flex flex-wrap gap-x-6">{related.map(link => <li key={link.slug}>
              <Link href={'/' + link.slug} className="inline-flex min-h-control items-center text-store-link underline underline-offset-4">{link.title}</Link>
            </li>)}</ul>
          </nav>}
        </div>
      </div>
    </article>
  </StoreShell>;
}
