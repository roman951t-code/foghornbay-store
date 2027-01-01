import type {ComponentProps} from 'react';
import {DialogContent} from '@/components/ui/dialog';
import {CardPhoto} from './card-photo';
import './product-dialog.css';

type Props = ComponentProps<typeof DialogContent> & {
  name: string;
  label: string;
  image?: ComponentProps<typeof CardPhoto>['image'];
};

export function ProductDialog({name, label, image, className, ...props}: Props) {
  return <DialogContent {...props} className={'product-dialog ' + className}
    headerContent={<div className="product-dialog-heading" aria-hidden="true">
      <CardPhoto image={image} fallback={name} />
      <div className="store-heading"><span>{label}</span><strong>{name}</strong></div>
    </div>} />;
}
