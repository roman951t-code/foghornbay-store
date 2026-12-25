import type {ReactNode} from 'react';
import {StoreShell} from './store-shell';

type Props = {
  name: string;
  description: string | null;
  alternateHref: string | null;
  trail?: ReactNode;
  children?: ReactNode;
};

export function CatalogEntry({name, description, alternateHref, trail, children}: Props) {
  return <StoreShell scope="listing" alternateHref={alternateHref}>
      {trail && <div className="mb-16">{trail}</div>}
      <h1 className="text-page-title leading-tight wrap-anywhere">{name}</h1>
      {description && <p className="mt-4 max-w-prose text-lead leading-relaxed text-muted-foreground">{description}</p>}
      {children}
  </StoreShell>;
}
