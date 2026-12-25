import type {ComponentProps} from 'react';
import {cva, type VariantProps} from 'class-variance-authority';
import {ArrowRight, Check, CircleCheck, CircleX, Copy, KeyRound, ListCollapse, Plus, RefreshCw, Save, Send, TicketPercent, Timer, UserRoundPlus, X} from 'lucide-react';
import {FiEdit2, FiFileText, FiLogOut, FiShoppingCart, FiTrash2, FiUserX, IoMdArrowBack, IoMailOutline, TbCategory2} from './store-icons';
import {cn} from '@/lib/utils';

// Share actions across locales, including links that use button styles.
const icons = {
  add: Plus, applyCoupon: TicketPercent, back: IoMdArrowBack, cancel: X, cart: FiShoppingCart,
  catalog: TbCategory2, collapse: ListCollapse, confirm: CircleCheck, copy: Copy, delete: FiTrash2,
  deleteAccount: FiUserX, edit: FiEdit2, email: IoMailOutline, keepOrder: Check, next: ArrowRight,
  orderDetails: FiFileText, cancelOrder: CircleX, password: KeyRound, register: UserRoundPlus,
  retry: RefreshCw, save: Save, send: Send, signOut: FiLogOut, wait: Timer
};
type ButtonAction = keyof typeof icons;

export function ButtonIcon({action}: {action: ButtonAction}) {
  const Icon = icons[action];
  return <Icon className="store-action-icon" size={18} aria-hidden="true" />;
}

export const buttonVariants = cva(
  'store-button inline-flex min-h-control min-w-control items-center justify-center gap-2 rounded-md text-sm font-medium motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary px-4 text-primary-foreground hover:brightness-95',
        cancel: 'store-cancel px-4',
        outline: 'store-outline border px-4 hover:bg-muted',
        icon: 'store-icon w-control hover:bg-muted'
      }
    },
    defaultVariants: {variant: 'default'}
  }
);

type ButtonProps = ComponentProps<'button'> & VariantProps<typeof buttonVariants> & {icon?: ButtonAction};

export function Button({className, variant, type = 'button', icon, children, ...props}: ButtonProps) {
  const action = icon ?? (variant === 'cancel' ? 'cancel' : undefined);
  return <button type={type} className={cn(buttonVariants({variant, className}))} {...props}>
    {action && <ButtonIcon action={action} />}{children}
  </button>;
}
