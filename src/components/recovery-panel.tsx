import {ArrowLeft} from 'lucide-react';
import Image from 'next/image';
import {ButtonIcon, Button, buttonVariants} from './ui/button';
import {LocalizedServiceStrip, ServiceStrip} from './service-strip';

type Props = {
  title: string; description: string; home: string; homeLabel: string;
} & ({catalog: string; retry?: never; action: string} | {catalog?: never; retry: () => void; action: string});

export function RecoveryPanel({title, description, home, homeLabel, catalog, retry, action}: Props) {
  return <section className="recovery-panel" aria-labelledby="recovery-title">
    {!retry && <span className="recovery-code" aria-hidden="true">404</span>}
    <h1 id="recovery-title">{title}</h1>
    <p role={retry ? 'alert' : undefined}>{description}</p>
    <div className="recovery-actions">
      {retry ? <Button icon="retry" onClick={retry}>{action}</Button>
        : <a className={buttonVariants()} href={catalog}><ButtonIcon action="catalog" />{action}</a>}
      <a className={buttonVariants({variant: 'outline'})} href={home}><ArrowLeft aria-hidden="true" />{homeLabel}</a>
    </div>
  </section>;
}

export function RecoveryFrame({home, children, standalone}: {
  home: string; children: React.ReactNode; standalone?: React.ComponentProps<typeof ServiceStrip>;
}) {
  return <div className="recovery-frame">
    <header className="store-chrome"><a href={home}><Image src="/brand/foghornbay-wordmark.png" alt="FOGHORNBAY" width={210} height={46} unoptimized /></a></header>
    {standalone ? <ServiceStrip {...standalone} /> : <LocalizedServiceStrip />}
    <main className="recovery-center">{children}</main>
  </div>;
}
