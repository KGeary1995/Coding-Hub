import { X } from 'lucide-react';
import { unreachableWords } from '../../../shared/phone-reach';
import { openSettings } from '../../state/settings-section';
import { dismissPhoneReach, usePhoneReach } from '../../state/phone-reach';

/** Paired phones or computers cannot reach this one: said here, since the person finds out only once they are away. */
export function PhoneReachNotice() {
  const { problem, dismissed } = usePhoneReach(); if (!problem || dismissed === problem.kind) return null;
  const { title, text } = unreachableWords(problem);
  return <article className="tr-toast" aria-label={title}>
    <header><strong>{title}</strong><button type="button" className="tr-toast-close icon-button small" aria-label="Dismiss the notice about phone access" onClick={dismissPhoneReach}><X /></button></header>
    <p>{text}</p>
    <footer><button type="button" className="tr-toast-action button small" onClick={() => openSettings('devices')}>Open phone settings</button></footer>
  </article>;
}
