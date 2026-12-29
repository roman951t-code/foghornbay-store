'use client';

import Image, {type ImageProps} from 'next/image';
import {useState, useSyncExternalStore} from 'react';

const subscribe = () => () => {};
const server = () => true;
const client = () => false;

// Chromium can keep a responsive image and its ancestors alive if a speculative
// render creates its srcset but never inserts it. A client-only mount waits for
// commit. Server HTML, preloads and hydration still use the original image.
export function StorefrontImage(props: ImageProps) {
  const hydrating = useSyncExternalStore(subscribe, client, server);
  const [ready, setReady] = useState(hydrating);
  if (!ready) return <span hidden ref={node => { if (node) setReady(true); }} />;
  // Next forwards this priority to the matching responsive preload link as well.
  // Uploaded photos must check publication on every request, including after removal.
  const uploaded = typeof props.src === 'string' && props.src.startsWith('/local-catalog/');
  return <Image {...props} alt={props.alt} unoptimized={uploaded || props.unoptimized}
    fetchPriority={props.fetchPriority ?? (props.preload ? 'high' : undefined)} />;
}

// The placeholder is behind the native image. Never wait for hydration to reveal a decoded photo.
export function StoreImage({src, alt, onLoad, onError, ...props}: ImageProps) {
  const [finished, setFinished] = useState<ImageProps['src']>();
  return <StorefrontImage {...props} src={src} alt={alt} data-image-pending={finished !== src || undefined}
    onLoad={event => {setFinished(src); onLoad?.(event);}}
    onError={onError && (event => {setFinished(src); onError(event);})} />;
}
