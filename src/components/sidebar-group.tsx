import type {ReactNode} from 'react';
import {ChevronDown} from 'lucide-react';

export function SidebarGroup({title, children}: {title: string; children: ReactNode}) {
  return <details className="sidebar-group" open>
    <summary>{title}<ChevronDown aria-hidden="true" /></summary>
    <ul>{children}</ul>
  </details>;
}
