'use client';

import {Pause, Play} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useEffect, useRef, useState} from 'react';
import {foghornHomeHref} from '@/lib/store-contact';
import {useAnimationPause} from './use-animation-pause';

type Copy = {
  demo: string; offer: string; invitation: string; question: string;
  contact: string; pause: string; resume: string;
};

function TypedOffer({phrases, running}: {phrases: [string, string, string]; running: boolean}) {
  const [{index, length, removing}, setFrame] = useState({index: 0, length: phrases[0].length, removing: true});
  const size = phrases[index].length;
  const count = phrases.length;
  useEffect(() => {
    if (!running) return;
    const delay = length === size ? 4200 : length === 0 ? 500 : removing ? 40 : 60;
    const timer = window.setTimeout(() => {
      if (length === 0) {
        setFrame({index: (index + 1) % count, length: 1, removing: false});
      } else {
        const erase = removing || length === size;
        setFrame({index, length: length + (erase ? -1 : 1), removing: erase});
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [count, index, length, removing, running, size]);

  // Stack all phrases in one grid cell so the contact link never moves while typing.
  return phrases.map((text, i) => i === index
    ? <span key={i} aria-hidden="true" data-typed={length}>
        {text.slice(0, length)}{length < size && <>
          <span className="service-caret">{text[length]}</span>
          <span className="service-tail">{text.slice(length + 1)}</span>
        </>}
      </span>
    : <span key={i} aria-hidden="true" className="service-spacer">{text}</span>);
}

export function ServiceStrip({demo, offer, invitation, question, contact, pause, resume}: Copy) {
  const strip = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [motion, setMotion] = useState(false);
  const [paused, rememberPause] = useAnimationPause('service');
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: no-preference)');
    const update = () => setMotion(preference.matches);
    update();
    preference.addEventListener('change', update);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(strip.current!);
    return () => {observer.disconnect(); preference.removeEventListener('change', update);};
  }, []);
  const running = motion && visible && !paused;
  const Icon = paused ? Play : Pause;
  return <div className="store-content mx-auto w-full max-w-(--store-max-width) mt-4 mb-(--store-content-gap) md:mt-6">
    <aside ref={strip} className="service-strip" aria-label={contact} data-motion={motion} data-running={running}>
      <div className="service-badge">
        <span className="service-label"><span>{demo}<span aria-hidden="true" data-label={demo} /></span></span>
        <button type="button" aria-label={paused ? resume : pause} title={paused ? resume : pause}
          onClick={() => rememberPause(!paused)}><Icon size={16} aria-hidden="true" /></button>
      </div>
      <p>
        <span className="sr-only">{offer}</span>
        {motion ? <TypedOffer key={offer} phrases={[offer, invitation, question]} running={running} />
          : <span aria-hidden="true">{offer}</span>}
      </p>
      <a href={foghornHomeHref} target="_blank" rel="noopener noreferrer">{contact}</a>
    </aside>
  </div>;
}

export function LocalizedServiceStrip() {
  const t = useTranslations('ServiceStrip');
  return <ServiceStrip demo={t('demo')} offer={t('offer')} invitation={t('invitation')} question={t('question')}
    contact={t('contact')} pause={t('pause')} resume={t('resume')} />;
}
