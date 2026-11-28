import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';

type CardProps = HTMLAttributes<HTMLDivElement> & { children: ReactNode };

export function Card({ children, className = '', ...props }: CardProps) {
  return (
    <div
      className={`rounded-xl border border-line bg-panel shadow-[0_12px_40px_rgba(0,0,0,0.16)] ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: 'neutral' | 'mint' | 'amber' | 'danger';
  children: ReactNode;
}

const badgeTones = {
  neutral: 'border-line bg-white/[0.04] text-muted',
  mint: 'border-mint/20 bg-mint/10 text-mint',
  amber: 'border-amber/20 bg-amber/10 text-amber',
  danger: 'border-danger/20 bg-danger/10 text-danger',
};

export function Badge({ children, className = '', tone = 'neutral', ...props }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] ${badgeTones[tone]} ${className}`}
      {...props}
    >
      {children}
    </span>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
}

const buttonVariants = {
  primary: 'bg-mint text-[#07120d] hover:bg-[#8aebc4]',
  secondary: 'border border-line bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]',
  danger: 'border border-danger/30 bg-danger/10 text-danger hover:bg-danger/20',
  ghost: 'text-muted hover:bg-white/[0.05] hover:text-white',
};

export function Button({
  children,
  className = '',
  variant = 'secondary',
  ...props
}: ButtonProps) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint/60 disabled:cursor-not-allowed disabled:opacity-50 ${buttonVariants[variant]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Terminal({
  children,
  title = 'fuserail · replay',
}: {
  children: ReactNode;
  title?: string;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-[#0a0c11] font-mono text-xs">
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-danger/80" />
        <span className="h-2 w-2 rounded-full bg-amber/80" />
        <span className="h-2 w-2 rounded-full bg-mint/80" />
        <span className="ml-2 text-[10px] text-muted">{title}</span>
      </div>
      <div className="p-3 text-slate-300">{children}</div>
    </div>
  );
}
