'use client';

import {StoreImage} from '@/components/ui/store-image';
import {ImageOff} from 'lucide-react';
import {useState} from 'react';

export function CardPhoto({image, fallback, deferred}: {image?: {url: string; alt: string}; fallback: string; deferred?: boolean}) {
  const [failed, setFailed] = useState(false);
  // Keep the same slide element and dimensions so Embla never has to rebuild its track.
  if (deferred) return <div className="card-photo grid place-items-center" aria-hidden="true" />;
  return <div className="card-photo grid place-items-center">
    {image && !failed ? <StoreImage src={image.url} alt={image.alt} fill quality={70} draggable={false} className="object-cover"
      sizes="auto, (min-width: 552px) 300px, calc(100vw - 2rem)" onError={() => setFailed(true)} /> :
      <ImageOff aria-label={fallback} role="img" className="text-muted-foreground" />}
  </div>;
}
