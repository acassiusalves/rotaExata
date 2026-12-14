'use client';
// Aba Recebidas do fechamento de caixa: cada confirmação de recebimento, da mais nova para a mais antiga, com paginação e as
// entregas de cada uma ao abrir a linha. Os desfeitos aparecem riscados, com quem desfez e o motivo; Desfazer só para admin e
// sócio. CashReceiptsView recebe os dados prontos (os testes usam dados de exemplo); CashReceiptsTab lê a página do servidor.
import { Fragment, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CashPostResult } from '@/components/earnings/cash-receive-dialog';
import { CASH_ENDPOINT, CashListError, CashPager, Chip, useCashList, type CashListState, type CashRequest } from '@/components/earnings/cash-shared';
import { VoidReceiptDialog } from '@/components/earnings/cash-void-dialog';
import { displayCents } from '@/lib/driver-statement';
import type { CashListReceipt, CashReceiptsPage } from '@/lib/earnings/cash-contract';
import {
  cashCount, cashDayLabel, cashItemDiff, cashListTexts, cashMethodLabel, cashReceiptAdjustText, cashReceiptBy, cashReceiptItemsText,
  cashReceiptSplitText, cashReceiptUnlinkedText, cashShortDay, cashVoidNote,
} from '@/lib/earnings/cash-text';

type VoidAction = { canVoid: boolean; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult> };

const COLUMNS = 7;

export function cashReceiptsPath(search: string, page: number): string {
  return CASH_ENDPOINT + '?lista=recebidas' + (search ? '&busca=' + encodeURIComponent(search) : '') + '&pagina=' + page;
}

function receivedLabel(day: string, today: string): string {
  return day === today ? 'Hoje' : cashDayLabel(day);
}

function ReceiptRows({ receipt, today, open, onToggle, canVoid, busy, onVoid }: VoidAction & {
  receipt: CashListReceipt; today: string; open: boolean; onToggle: (id: string) => void;
}) {
  const voided = !!receipt.voidedAt;
  const strike = voided ? ' line-through' : '';
  const panelId = 'recebimento-' + receipt.id;
  const day = receivedLabel(receipt.receivedOn, today);
  // Recebimento antigo maior que as entregas (convertido com sobra): a parte sem entrega aparece na lista aberta.
  const adjust = cashReceiptAdjustText(receipt.items);
  // Desfeito: as linhas extras ficam apagadas como o resto da linha.
  const sub = 'mt-0.5 text-xs text-muted-foreground';
  const unlinked = receipt.cents - receipt.items.reduce((sum, item) => sum + item.cents, 0);
  return <Fragment>
    <tr data-receipt={receipt.id} className={'border-b' + (voided ? ' text-muted-foreground' : '') + (open ? ' bg-muted/40' : '')}>
      <td className="w-10 px-3 py-3">
        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-expanded={open} aria-controls={panelId}
          aria-label={(open ? 'Fechar' : 'Abrir') + ' as entregas de ' + (receipt.driverName ?? 'entregador') + ', ' + day} onClick={() => onToggle(receipt.id)}>
          {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
        </Button>
      </td>
      <td className={'whitespace-nowrap px-3 py-3' + strike}>{day}</td>
      <td className="px-3 py-3 font-medium">{receipt.driverName}</td>
      <td className="max-w-72 px-3 py-3">
        <p className={strike}>{cashReceiptItemsText(receipt.items)}</p>
        {adjust && <p className={sub}>{adjust}</p>}
        {voided && <p className="mt-0.5 text-xs text-muted-foreground">{cashVoidNote(receipt)}</p>}
        {receipt.note && <p className="mt-0.5 whitespace-pre-line text-xs text-muted-foreground">{receipt.note}</p>}
      </td>
      <td className={'whitespace-nowrap px-3 py-3 text-right tabular-nums' + (voided ? ' line-through' : ' font-semibold')}>{displayCents(receipt.cents)}
        <span className={sub + ' block font-normal'}>{cashReceiptSplitText(receipt)}</span>
      </td>
      <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{cashReceiptBy(receipt)}</td>
      <td className="px-3 py-3 text-right">
        {voided ? <Chip tone="red">Desfeito</Chip>
          : canVoid && <VoidReceiptDialog receipt={receipt} busy={busy} onVoid={onVoid} className="h-8" />}
      </td>
    </tr>
    {open && <tr id={panelId} data-receipt-items={receipt.id} className="border-b bg-muted/20">
      <td colSpan={COLUMNS} className="px-3 pb-4 pt-1 pl-14">
        {receipt.items.length > 0 ? <div className="overflow-x-auto rounded-md border bg-background"><table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground">
            <th className="px-3 py-2 font-medium">Dia</th><th className="px-3 py-2 font-medium">Pedido</th><th className="px-3 py-2 font-medium">Cliente</th>
            <th className="px-3 py-2 text-right font-medium">Valor</th><th className="px-3 py-2 text-right font-medium">Recebido</th>
            <th className="px-3 py-2 font-medium">Forma</th><th className="px-3 py-2 font-medium">Diferença</th>
          </tr></thead>
          <tbody>
          {receipt.items.map(item => {
            const diff = cashItemDiff(item);
            return <tr key={item.stopKey} className="border-b last:border-0">
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{cashDayLabel(item.routeDay)}</td>
              <td className="whitespace-nowrap px-3 py-2"><span className="rounded-md border px-2 py-0.5 font-mono text-xs">{item.orderNumber ?? '—'}</span></td>
              <td className="px-3 py-2">{item.customerName ?? '—'}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{displayCents(item.dueCents)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{displayCents(item.cents)}</td>
              <td className="px-3 py-2"><Chip tone={item.method === 'pix' ? 'sky' : 'gray'}>{cashMethodLabel[item.method]}</Chip></td>
              <td className="whitespace-nowrap px-3 py-2">{diff ? <Chip tone={diff.tone}>{diff.text}</Chip> : <span className="text-muted-foreground">—</span>}</td>
            </tr>;
          })}
          {unlinked > 0 && <tr data-receipt-unlinked=""><td colSpan={7} className="px-3 py-2 text-muted-foreground">{cashReceiptUnlinkedText(unlinked)}</td></tr>}
        </tbody></table></div> : <p className="py-1.5 text-sm text-muted-foreground">Sem entregas ligadas</p>}
      </td>
    </tr>}
  </Fragment>;
}

export function CashReceiptsView({ list, search, startDay, today, expanded, canVoid, busy, onSearch, onPage, onToggle, onVoid, onRetry }: VoidAction & {
  list: CashListState<CashReceiptsPage>; search: string; startDay: string; today: string; expanded: string[];
  onSearch: (value: string) => void; onPage: (page: number) => void; onToggle: (id: string) => void; onRetry?: () => void;
}) {
  const { page, loading, error } = list;
  return <>
    <CashListError message={error} onRetry={onRetry} />
    {!page && loading && <p role="status" className="text-sm text-muted-foreground">Carregando os recebimentos…</p>}
    {(page || search) && <section aria-label="Recebimentos" aria-busy={loading} className={'rounded-lg border bg-card shadow-sm transition-opacity ' + (loading ? 'opacity-60' : '')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <span className="text-sm text-muted-foreground">{page && page.total > 0 && cashCount(page.total, 'recebimento', 'recebimentos') + ' desde ' + cashShortDay(startDay)}</span>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={event => onSearch(event.target.value)} placeholder="Buscar entregador" aria-label="Buscar entregador" className="h-9 pl-9" />
        </div>
      </div>
      {page && (page.rows.length > 0 ? <div className="relative overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-muted-foreground">
            <th className="h-11 w-10 px-3"><span className="sr-only">Abrir</span></th>
            <th className="h-11 px-3 font-medium">Recebido em</th><th className="h-11 px-3 font-medium">Entregador</th>
            <th className="h-11 px-3 font-medium">Entregas</th><th className="h-11 px-3 text-right font-medium">Valor</th>
            <th className="h-11 px-3 font-medium">Confirmado por</th><th className="h-11 px-3"><span className="sr-only">Ações</span></th>
          </tr></thead>
          <tbody>{page.rows.map(receipt => <ReceiptRows key={receipt.id} receipt={receipt} today={today} open={expanded.includes(receipt.id)}
            onToggle={onToggle} canVoid={canVoid} busy={busy} onVoid={onVoid} />)}</tbody>
        </table>
      </div> : <p className="p-6 text-sm text-muted-foreground">{search ? cashListTexts.noReceiptsFound : cashListTexts.noReceipts}</p>)}
      {page && <CashPager page={page.page} pageSize={page.pageSize} total={page.total} shown={page.rows.length} one="recebimento" many="recebimentos"
        disabled={loading} onPage={onPage} />}
    </section>}
  </>;
}

export function CashReceiptsTab({ request, message, refresh, startDay, today, canVoid, busy, onVoid }: VoidAction & {
  request: CashRequest; message: (error: unknown) => string; startDay: string; today: string;
  // Muda depois de confirmar ou desfazer um recebimento e no Atualizar: a página é relida.
  refresh: number;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string[]>([]);
  // A busca vai ao servidor 300 ms depois de parar de digitar e volta para a página 1.
  useEffect(() => {
    const text = search.trim();
    if (text === query) return;
    const timer = setTimeout(() => { setQuery(text); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [search, query]);
  const [list, retry] = useCashList<CashReceiptsPage>(request, cashReceiptsPath(query, page), refresh, message);
  return <CashReceiptsView list={list} search={search} startDay={startDay} today={today} expanded={expanded} canVoid={canVoid} busy={busy}
    onSearch={setSearch} onPage={setPage} onToggle={id => setExpanded(open => open.includes(id) ? open.filter(item => item !== id) : [...open, id])}
    onVoid={onVoid} onRetry={retry} />;
}
