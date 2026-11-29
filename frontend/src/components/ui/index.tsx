import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad';

/** One focus treatment for every interactive element. */
export const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas';

type CardProps = HTMLAttributes<HTMLDivElement> & { children: ReactNode };

export function Card({ children, className = '', ...props }: CardProps) {
  return (
    <div className={`rounded-lg border border-white/[0.08] bg-surface ${className}`} {...props}>
      {children}
    </div>
  );
}

const tagTones: Record<Tone, string> = {
  neutral: 'border-white/[0.08] text-zinc-400',
  ok: 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-400',
  warn: 'border-amber-500/30 bg-amber-500/[0.08] text-amber-400',
  bad: 'border-red-500/30 bg-red-500/[0.08] text-red-400',
};

interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  children: ReactNode;
}

/** Compact monospace state tag. Use only for real operational state. */
export function Tag({ children, className = '', tone = 'neutral', ...props }: TagProps) {
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded border px-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.04em] ${tagTones[tone]} ${className}`}
      {...props}
    >
      {children}
    </span>
  );
}

const dotTones: Record<Tone, string> = {
  neutral: 'bg-zinc-600',
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  bad: 'bg-red-500',
};

export function Dot({ tone = 'neutral', className = '' }: { tone?: Tone; className?: string }) {
  return <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${dotTones[tone]} ${className}`} />;
}

export function SectionLabel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p className={`text-[11px] font-medium uppercase tracking-[0.08em] text-muted ${className}`}>
      {children}
    </p>
  );
}

const calloutTones: Record<Exclude<Tone, 'ok'>, string> = {
  neutral: 'border-zinc-600 bg-white/[0.02] text-zinc-300',
  warn: 'border-amber-500 bg-amber-500/[0.06] text-amber-100',
  bad: 'border-red-500 bg-red-500/[0.06] text-red-200',
};

interface CalloutProps extends HTMLAttributes<HTMLDivElement> {
  tone?: Exclude<Tone, 'ok'>;
  children: ReactNode;
}

/** Restrained left-bordered note for warnings and errors. */
export function Callout({ tone = 'warn', children, className = '', ...props }: CalloutProps) {
  return (
    <div className={`border-l-2 px-3 py-2 text-[13px] leading-5 ${calloutTones[tone]} ${className}`} {...props}>
      {children}
    </div>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
  size?: 'sm' | 'md';
}

const buttonVariants = {
  primary: 'bg-zinc-50 text-zinc-950 hover:bg-zinc-200',
  secondary: 'border border-white/[0.1] bg-white/[0.03] text-zinc-200 hover:bg-white/[0.06]',
  ghost: 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100',
  danger: 'border border-red-500/40 text-red-400 hover:bg-red-500/10',
  success: 'bg-emerald-600 text-white hover:bg-emerald-500',
};

const buttonSizes = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-8 px-3 text-[13px]',
};

export function Button({
  children,
  className = '',
  variant = 'secondary',
  size = 'md',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${focusRing} ${buttonVariants[variant]} ${buttonSizes[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight text-zinc-50">{title}</h1>
        <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
