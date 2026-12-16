import { forwardRef, type ComponentPropsWithoutRef } from 'react';

export const ViewTextArea = forwardRef<HTMLTextAreaElement, Omit<ComponentPropsWithoutRef<'textarea'>, 'className'>>(
  function ViewTextArea(props, ref) {
    return <textarea {...props} ref={ref} className="fm-view-text-area" />;
  },
);
