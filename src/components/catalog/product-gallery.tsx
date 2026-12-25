'use client';

import {StoreImage} from '@/components/ui/store-image';
import {ChevronLeft, ChevronRight, ImageOff, Maximize2, ZoomIn, ZoomOut} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useEffect, useId, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import {handleCarouselKey, useStoreCarousel} from './use-store-carousel';

type Photo = {id: string; url: string; alt: string};
export function ProductGallery({images, name}: {images: Photo[]; name: string}) {
  const t = useTranslations('ProductDetail');
  const card = useTranslations('ProductCard');
  const {viewport, selected, step, onKey, scrollTo} = useStoreCarousel();
  const captionId = useId();
  const zoomView = useRef<HTMLDivElement>(null);
  const thumbs = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [dialogIndex, setDialogIndex] = useState(0);
  const [magnified, setMagnified] = useState(false);
  useEffect(() => {
    const strip = thumbs.current;
    const button = strip?.children[selected];
    if (!strip || !button) return;
    const item = button.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
  }, [selected]);
  if (!images.length) return <div className="detail-gallery detail-photo detail-photo-empty">
    <ImageOff aria-hidden="true" />{card('noPhoto')}</div>;
  function changeOpen(next: boolean) {
    if (next) setDialogIndex(selected);
    else setMagnified(false);
    setOpen(next);
  }
  function stepDialog(direction: -1 | 1) {
    setDialogIndex(index => (index + direction + images.length) % images.length);
  }
  const active = images[selected] ?? images[0];
  const expanded = images[dialogIndex] ?? images[0];
  const controls = (move: typeof step) => images.length > 1 && <>
    <button type="button" className="gallery-arrow start-1" aria-label={card('previousPhoto')} onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></button>
    <button type="button" className="gallery-arrow end-1" aria-label={card('nextPhoto')} onClick={() => move(1)}><ChevronRight aria-hidden="true" /></button>
  </>;
  return <section data-carousel="detail" className="detail-gallery" aria-label={card('photos', {name})} onKeyDown={onKey}>
    <div className="relative">
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger asChild>
          <button type="button" ref={viewport} className="detail-stage carousel-viewport" aria-label={t('zoom')}
            aria-describedby={captionId} title={t('zoom')} onClickCapture={event => {
              // Embla can suppress the next click after a swipe. Keep keyboard and assistive activation available.
              if (event.detail === 0) {
                event.preventDefault();
                changeOpen(true);
              }
            }}>
            <span className="carousel-track">{images.map((photo, index) => <span key={photo.id} className="detail-photo">
              <StoreImage src={photo.url} alt={photo.alt} fill preload={index === 0} draggable={false}
                sizes="(min-width: 1200px) 690px, (min-width: 900px) 828px, 100vw" className="object-cover" />
            </span>)}</span>
            <span className="detail-zoom-icon" aria-hidden="true"><Maximize2 size={16} /></span>
          </button>
        </DialogTrigger>
        <DialogContent title={card('photos', {name})} closeLabel={card('close')} className="gallery-modal"
          headerContent={<p aria-live="polite"><span className="store-heading block">
            {card('position', {current: dialogIndex + 1, count: images.length})}
          </span></p>}
          headerAction={<Button variant="icon" aria-pressed={magnified} aria-label={t('magnify')} title={t('magnify')}
            onClick={() => setMagnified(!magnified)}>
            {magnified ? <ZoomOut aria-hidden="true" /> : <ZoomIn aria-hidden="true" />}
          </Button>}
          onOpenAutoFocus={event => { event.preventDefault(); zoomView.current?.focus(); }}>
          <div data-carousel="detail" ref={zoomView} tabIndex={-1} className="gallery-view" onKeyDown={event => {
            if (magnified && event.target === event.currentTarget.firstElementChild) return;
            handleCarouselKey(event, images.length, stepDialog, setDialogIndex);
          }}>
            <div key={expanded.id} className="gallery-image" tabIndex={magnified ? 0 : undefined}
              role="group" aria-label={expanded.alt}>
              <StoreImage src={expanded.url} alt={expanded.alt} width={1600} height={1200}
                sizes={magnified ? '(min-width: 1180px) 2200px, 200vw' : '(min-width: 1180px) 1100px, 100vw'}
                className={magnified ? 'block h-auto w-[200%] max-w-none' : 'size-full object-contain'} />
            </div>
            {controls(stepDialog)}
          </div>
        </DialogContent>
      </Dialog>
      {controls(step)}
    </div>
    {images.length > 1 && <div ref={thumbs} className="detail-thumbs" aria-label={t('selectPhoto')} role="group">
      {images.map((photo, index) => <button key={photo.id} type="button" aria-current={index === selected ? 'true' : undefined}
        aria-label={t('photoNumber', {n: index + 1})} onClick={() => scrollTo(index)}>
        <span>{index + 1}</span>
        <StoreImage src={photo.url} alt="" width={98} height={98} />
      </button>)}
    </div>}
    <span id={captionId} className="sr-only" aria-live="polite">{card('position', {current: selected + 1, count: images.length})} · {active.alt}</span>
  </section>;
}
