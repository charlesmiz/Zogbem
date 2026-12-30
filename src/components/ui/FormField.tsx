import type { InputHTMLAttributes, ReactNode } from 'react';

interface FormFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  id: string;
  helperText?: string;
  error?: string;
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
}

export function FormField({
  label,
  id,
  helperText,
  error,
  leftSlot,
  rightSlot,
  className = '',
  ...rest
}: FormFieldProps) {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-[13px] font-semibold tracking-wide text-ink"
      >
        {label}
      </label>
      <div className="relative flex items-center">
        {leftSlot && (
          <div className="pointer-events-none absolute left-4 flex items-center text-brand-teal">
            {leftSlot}
          </div>
        )}
        <input
          id={id}
          aria-invalid={Boolean(error)}
          className={`min-h-[52px] w-full rounded-full border-2 bg-canvas/60 py-3 text-[15px] text-ink placeholder:text-ink-muted/70 transition-[border-color,background-color,box-shadow] focus:bg-surface focus:shadow-[0_0_0_4px_rgba(8,132,123,0.16)] focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-canvas disabled:text-ink-muted ${
            leftSlot ? 'pl-11' : 'px-5'
          } ${rightSlot ? 'pr-12' : 'pr-5'} ${
            error ? 'border-status-danger' : 'border-transparent focus:border-brand-teal'
          } ${className}`}
          {...rest}
        />
        {rightSlot && (
          <div className="absolute right-2 flex items-center">
            {rightSlot}
          </div>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs font-medium text-status-danger">
          {error}
        </p>
      ) : helperText ? (
        <p className="text-xs text-ink-muted">{helperText}</p>
      ) : null}
    </div>
  );
}
