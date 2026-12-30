import {publicMetadata} from '@/lib/store-seo';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {StoreShell} from '@/components/store-shell';
import {routing} from '@/i18n/routing';

type Props = {params: Promise<{locale: string}>; searchParams: Promise<Record<string, string | string[] | undefined>>};

export async function generateMetadata({params, searchParams}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Store'});
  return publicMetadata(locale, '/demo', {
    title: t('demo'), description: t('demoNotice'), hasQuery: Object.keys(await searchParams).length > 0
  });
}

export default async function DemoPage({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations('Store');
  const checkout = await getTranslations('Checkout');
  const auth = await getTranslations('Auth');
  return <StoreShell>
    <article className="mx-auto max-w-3xl">
      <h1 className="text-page-title leading-tight font-semibold">{t('demo')}</h1>
      <p className="mt-4 max-w-prose text-lead leading-relaxed text-muted-foreground">{t('demoNotice')}</p>
      <div className="mt-8 divide-y border-y">
        {(['delivery', 'returns'] as const).map(section => <section key={section} className="py-6" aria-labelledby={section}>
          <h2 id={section} tabIndex={-1} className="text-lead font-semibold">{t(section)}</h2>
          <p className="mt-2 leading-relaxed text-muted-foreground">{t(section === 'delivery' ? 'deliveryDetails' : 'returnDetails')}</p>
        </section>)}
        <section className="py-6" aria-labelledby="account-terms">
          <h2 id="account-terms" tabIndex={-1} className="text-lead font-semibold">{auth('termsTitle')}</h2>
          <p className="mt-2 leading-relaxed text-muted-foreground">{auth('termsBody')}</p>
        </section>
        <section className="py-6" aria-labelledby="checkout-privacy">
          <h2 id="checkout-privacy" tabIndex={-1} className="text-lead font-semibold">{checkout('privacy')}</h2>
          <p className="mt-2 leading-relaxed text-muted-foreground">{checkout('privacyDetails')}</p>
        </section>
      </div>
    </article>
  </StoreShell>;
}
