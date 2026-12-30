'use client';
import type {ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {AddressFields} from '@/components/account/address-fields';
import {DemoDataNotice} from '@/components/account/demo-data-notice';
import {Button} from '@/components/ui/button';
import {FaTruck, IoMdCheckmarkCircleOutline, RiBankCardFill} from '@/components/ui/store-icons';
import {ChevronDown} from 'lucide-react';
import {Link} from '@/i18n/navigation';
import type {Fields} from '@/lib/checkout-session';
import {deliveryCarriers, demoRatesUsd, type DeliveryCarrier} from '@/lib/delivery';

export const emptyFields: Fields = {given: '', family: '', middle: '', email: '', phone: '', countryCode: 'UA',
  region: '', city: '', postalCode: '', addressLine1: '', addressLine2: '', terms: false, privacy: false};

export function Panel({title, children}: {title: string; children: ReactNode}) {
  return <details className="checkout-panel" open><summary>{title}<ChevronDown size={18} aria-hidden="true" /></summary>
    <div className="checkout-panel-body">{children}</div></details>;
}
type TextField = 'given' | 'family' | 'middle' | 'email' | 'phone';
export function CheckoutFields({fields, countries, update, disabled, hasOthers, saved, feedback, invalid, carrier}: {
  carrier: DeliveryCarrier;
  fields: Fields; countries: Record<string, string>; update: (patch: Partial<Fields>) => void; disabled: boolean; hasOthers?: boolean;
  saved: boolean; feedback: string; invalid: string;
}) {
  const t = useTranslations('Checkout');
  const profile = useTranslations('Profile');
  const group = !invalid ? null : ['given', 'family', 'middle'].includes(invalid) ? 'names' :
    ['email', 'phone'].includes(invalid) ? 'contacts' : 'address';
  const error = <p id="checkout-field-error">{feedback}</p>;
  function field(key: TextField, autoComplete: string, required = false, type = 'text') {
    return <label className="checkout-field"><span>{t(key)}{required && <span className="checkout-required"> *</span>}</span>
      <input name={key} autoComplete={autoComplete} type={type} required={required} value={fields[key]}
        aria-invalid={invalid === key || undefined} aria-describedby={invalid === key ? 'checkout-field-error' : undefined}
        maxLength={key === 'email' ? 254 : 200}
        onChange={e => update({[key]: e.target.value})} /></label>;
  }
  return <fieldset className="checkout-sections" disabled={disabled} aria-describedby="demo-data-checkout">
    <Panel title={t('contact')}>
      <div className="checkout-group">
        <DemoDataNotice area="checkout" />
        <div className="checkout-grid names">
          {field('given','given-name',true)}{field('family','family-name',true)}{field('middle','additional-name')}
        </div>
        {group === 'names' && error}
      </div>
      <div className="checkout-group">
        <div className="checkout-grid">{field('email','email',false,'email')}{field('phone','tel',false,'tel')}</div>
        {group === 'contacts' ? error : <p className="checkout-hint">{t('contactHelp')}</p>}
      </div>
      <div className="checkout-group"><h3>{t('address')}</h3>
        <AddressFields hasOthers={hasOthers} fields={fields} countries={countries} update={update}
          error={group === 'address' ? {field: invalid, description: 'checkout-field-error'} : undefined} />
        {group === 'address' && error}
        <div className="checkout-save">
          <p role="status" id="checkout-save-status" tabIndex={-1}>{saved ? profile('saved') : !invalid && feedback ? feedback : t('saveHelp')}</p>
          <Button icon="save" variant="outline" type="submit" name="saveDetails" disabled={saved}>{profile('save')}</Button>
        </div>
      </div>
    </Panel>
    <CheckoutMethods carrier={carrier} onCarrier={carrier => update({carrier})} />
  </fieldset>;
}

export function CheckoutMethods({carrier, onCarrier}: {carrier: DeliveryCarrier; onCarrier: (value: DeliveryCarrier) => void}) {
  const home = useTranslations('Home');
  const t = useTranslations('Checkout');
  const carriers = useTranslations('Carriers');
  return <>
    <Panel title={t('delivery')}>
      <fieldset className="checkout-group checkout-delivery" aria-describedby="delivery-rates">
        <legend className="sr-only">{t('demoDelivery')}</legend>
        <div className="checkout-carriers">
          {deliveryCarriers.map(value => <label key={value}>
            <FaTruck size={24} aria-hidden="true" /><span>{carriers(value)}</span>
            <input className="choice-radio" type="radio" name="carrier" value={value} checked={carrier === value} onChange={() => onCarrier(value)} />
          </label>)}
        </div>
        <div className="checkout-delivery-info">
          <div><strong>{t('demoDelivery')}</strong><p id="delivery-rates">{t('deliveryHelp', demoRatesUsd)}</p></div>
          <Link className="inline-flex min-h-control items-center underline" href="/return-refund" target="_blank" rel="noopener">{home('returns')}</Link>
        </div>
      </fieldset>
    </Panel>
    <Panel title={t('payment')}><div className="checkout-group"><div className="checkout-method"><RiBankCardFill aria-hidden="true" /><div><strong>{t('demoPayment')}</strong>
      <p>{t('paymentHelp')}</p></div><IoMdCheckmarkCircleOutline aria-hidden="true" /></div></div></Panel>
  </>;
}
