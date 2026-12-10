import type { ReactElement,ReactNode } from 'react';

export type LinkLike = (props: { href: string; className?: string; 'aria-label'?: string; children: ReactNode }) => ReactElement;

export const PlainLink: LinkLike = ({ href, className, 'aria-label': ariaLabel, children }) =>
  <a href={href} className={className} aria-label={ariaLabel}>{children}</a>;

const buttonClass = 'inline-flex h-9 items-center justify-center rounded-md border bg-background px-3 text-sm font-medium';

export function BackLink({ href, label, Link = PlainLink }: { href: string; label: string; Link?: LinkLike }) {
  return <Link href={href} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary">
    <span aria-hidden="true" className="text-primary">←</span><span className="text-primary">{label}</span>
  </Link>;
}

const tones = {
  amber: 'bg-amber-100 text-amber-900',
  green: 'bg-emerald-100 text-emerald-800',
  red: 'bg-red-100 text-red-700',
  gray: 'bg-muted text-muted-foreground',
  violet: 'bg-primary/10 text-primary',
} as const;

export function StateChip({ label, tone }: { label: string; tone: keyof typeof tones }) {
  return <span className={'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ' + tones[tone]}>{label}</span>;
}

export function MoneyRow({ label, value, hint, strong, minus }: { label: ReactNode; value: ReactNode; hint?: ReactNode; strong?: boolean; minus?: boolean }) {
  return <div className={'flex items-start justify-between gap-3 py-2 text-sm' + (strong ? ' font-semibold' : '')}>
    <div className="min-w-0"><div className="text-foreground">{label}</div>{hint && <div className="mt-0.5 text-xs font-normal text-muted-foreground">{hint}</div>}</div>
    <div className={'shrink-0 tabular-nums' + (minus ? ' text-red-700' : ' text-foreground')}>{minus && '− '}{value}</div>
  </div>;
}

export function ScreenMessage({ title, retry, back, Link = PlainLink }: { title: string; retry?: () => void; back?: { href: string; label: string }; Link?: LinkLike }) {
  return <section role="status" className="space-y-3 rounded-lg border bg-background p-5 text-sm">
    <p className="text-foreground">{title}</p>
    {(retry || back) && <div className="flex flex-wrap gap-2">
      {retry && <button type="button" className={buttonClass} onClick={retry}>Tentar novamente</button>}
      {back && <Link href={back.href} className={buttonClass}>{back.label}</Link>}
    </div>}
  </section>;
}

export function DriverOnlyNotice({ Link = PlainLink }: { Link?: LinkLike } = {}) {
  return <ScreenMessage title="Disponível só na conta do entregador." back={{ href: '/driver/earnings', label: 'Voltar para Meus ganhos' }} Link={Link} />;
}
