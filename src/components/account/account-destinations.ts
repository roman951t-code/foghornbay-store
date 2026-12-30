import {FiHeart, IoBagCheckOutline, VscFeedback} from '@/components/ui/store-icons';
import {MonitorSmartphone, UserRoundCheck, UserRoundCog} from 'lucide-react';

export const accountDestinations = [
  {id: 'profile', href: '/cabinet', label: 'Profile.title', icon: UserRoundCog},
  {id: 'orders', href: '/cabinet/orders', label: 'Orders.title', icon: IoBagCheckOutline},
  {id: 'reviews', href: '/cabinet/feedback', label: 'Reviews.title', icon: VscFeedback},
  {id: 'wishlist', href: '/wishlist', label: 'Store.wishlist', icon: FiHeart},
  {id: 'viewed', href: '/cabinet/reviewed', label: 'Viewed.title', icon: UserRoundCheck},
  {id: 'sessions', href: '/cabinet/sessions', label: 'Sessions.title', icon: MonitorSmartphone}
] as const;
