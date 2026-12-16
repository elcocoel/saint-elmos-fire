// Fire's setup search field. One implementation for setup and Settings.
import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes } from 'react';
import { MagnifyingGlass, X } from '@phosphor-icons/react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'type' | 'onChange'> & {
  label: string; value: string; change: (value: string) => void; clearLabel?: string;
};

export const SearchField = forwardRef<HTMLInputElement, Props>(function SearchField({
  label, value, change, clearLabel = 'Clear search', onKeyDown, ...input
}, ref) {
  const field = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => field.current!);
  return <div className="fm-filter fr-search">
    <MagnifyingGlass aria-hidden="true" />
    <input {...input} ref={field} type="search" aria-label={label} value={value}
      placeholder={input.placeholder ?? label} onChange={event => change(event.currentTarget.value)}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (!event.defaultPrevented && event.key === 'Escape' && value) {
          event.preventDefault(); event.stopPropagation(); change('');
        }
      }} />
    {value && <button type="button" aria-label={clearLabel} onClick={() => { change(''); field.current?.focus(); }}><X aria-hidden /></button>}
  </div>;
});
