'use client';
// Peças comuns das abas do fechamento de caixa: selos, cartões, chips de filtro, aviso de leitura desatualizada, paginação e a
// leitura das listas por período.
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cashListTexts, cashPageOf, cashShowing, type CashTone } from '@/lib/earnings/cash-text';

export const CASH_ENDPOINT = '/api/financeiro/caixa';
export type CashRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

const toneClass: Record<CashTone | 'sky' | 'red', string> = {
  green: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  amber: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  gray: 'bg-muted text-muted-foreground',
  sky: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  red: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200',
};
export function Chip({ tone, children }: { tone: CashTone | 'sky' | 'red'; children: ReactNode }) {
  return <span className={'inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ' + toneClass[tone]}>{children}</span>;
}

export function StatCard({ title, icon, value, hint }: { title: string; icon?: ReactNode; value: ReactNode; hint: ReactNode }) {
  return <div className="rounded-lg border bg-card p-5 shadow-sm">
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{title}</p>{icon}</div>
    <div className="mt-2 text-2xl font-bold tabular-nums">{value}</div>
    <div className="text-xs text-muted-foreground">{hint}</div>
  </div>;
}

export function FilterChip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return <button type="button" aria-pressed={active} onClick={onClick}
    className={'rounded-full border px-3 py-1 text-xs font-medium transition-colors ' + (active ? 'border-foreground bg-foreground text-background' : 'bg-background hover:bg-muted')}>
    {label}</button>;
}

export function StaleNotice() {
  return <p role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{cashListTexts.stale}</p>;
}

// Erro ao ler a lista, com "Tentar novamente" quando tentar de novo pode adiantar.
export function CashListError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  if (!message) return null;
  return <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
    <span className="flex items-center gap-2"><TriangleAlert className="size-4 text-destructive" aria-hidden="true" />{message}</span>
    {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry}>Tentar novamente</Button>}
  </div>;
}

// Paginação das listas: "Mostrando A a B de N", "Página X de Y", Anterior e Próxima. Numa página além da última (a lista
// encolheu), só o Anterior, que volta para a última página.
export function CashPager({ page, pageSize, total, shown, one, many, disabled, onPage }: {
  page: number; pageSize: number; total: number; shown: number; one: string; many: string; disabled: boolean; onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0 && page <= 1) return null;
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm">
    <span className="text-muted-foreground">{shown > 0 ? cashShowing(page, pageSize, shown, total, one, many) + ' · ' + pageSize + ' por página' : ''}</span>
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" className="h-9 gap-1" data-pager="previous" disabled={disabled || page <= 1}
        onClick={() => onPage(Math.min(page - 1, pages))}><ChevronLeft className="size-4" aria-hidden="true" />{cashListTexts.previous}</Button>
      {page <= pages && <span className="px-2 tabular-nums">{cashPageOf(page, pages)}</span>}
      <Button type="button" variant="outline" size="sm" className="h-9 gap-1" data-pager="next" disabled={disabled || page >= pages}
        onClick={() => onPage(page + 1)}>{cashListTexts.next}<ChevronRight className="size-4" aria-hidden="true" /></Button>
    </div>
  </div>;
}

// Lista de uma aba: a página lida (a anterior fica na tela, apagada, enquanto a próxima carrega), se está carregando e o erro.
export type CashListState<T> = { page: T | null; loading: boolean; error: string };

// Lê a página do caminho dado (null: nada a pedir) e relê quando o caminho, refresh (depois de confirmar ou desfazer um
// recebimento, ou de Atualizar) ou o "Tentar novamente" mudam. Resposta de um pedido antigo é descartada.
export function useCashList<T>(request: CashRequest, path: string | null, refresh: number, message: (error: unknown) => string) {
  const [state, setState] = useState<CashListState<T>>({ page: null, loading: path !== null, error: '' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (path === null) { setState({ page: null, loading: false, error: '' }); return; }
    const controller = new AbortController();
    setState(previous => ({ ...previous, loading: true, error: '' }));
    request<T>(path, { signal: controller.signal })
      .then(page => { if (!controller.signal.aborted) setState({ page, loading: false, error: '' }); })
      // Com erro, a página anterior sai da tela: ela é de outro filtro e enganaria.
      .catch(reason => { if (!controller.signal.aborted) setState({ page: null, loading: false, error: message(reason) }); });
    return () => controller.abort();
  }, [request, path, refresh, retry, message]);
  return [state, () => setRetry(n => n + 1)] as const;
}
