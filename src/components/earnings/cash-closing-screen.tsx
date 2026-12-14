'use client';
// Tela Fechamento de caixa do financeiro: o dinheiro que cada entregador recebeu nas entregas, em duas abas. Em aberto mostra
// o que cada um ainda deve, por dia e por entrega, e recebe marcando entregas (uma a uma, o dia inteiro ou tudo); Recebidas
// mostra cada confirmação. Recebe da página a função que fala com a API e a mensagem geral de erro (as duas vêm da sessão do
// financeiro); as partes visuais ficam em arquivos próprios e recebem os dados prontos (os testes usam dados de exemplo).
import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, HandCoins, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CashOpenView, cashMark, cashOpenDrivers } from '@/components/earnings/cash-open-tab';
import { CashReceiptsTab } from '@/components/earnings/cash-receipts-tab';
import { CashReceiveDialog, type CashLedgerState, type CashPostResult, type CashReceiving } from '@/components/earnings/cash-receive-dialog';
import { CASH_ENDPOINT, type CashRequest } from '@/components/earnings/cash-shared';
import type { CashCommand, CashDriverDetail, CashOverview, CashReceiveInput } from '@/lib/earnings/cash-contract';
import { cashClock, cashErrorText, cashListErrorText } from '@/lib/earnings/cash-text';

const endpoint = CASH_ENDPOINT;
export type { CashRequest };
export type CashDetailState = CashLedgerState;
type CashTab = 'aberto' | 'recebidas';

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}
// Conta com erro sai, para o efeito da tela pedir de novo.
const withoutError = (details: Record<string, CashDetailState>, driverId: string) =>
  details[driverId]?.status === 'error' ? without(details, driverId) : details;

export function CashClosingScreen({ request, canVoid, fallbackMessage }: {
  request: CashRequest;
  // Só admin e sócio desfazem recebimentos (o servidor recusa os outros papéis).
  canVoid: boolean;
  // Mensagem dos erros que não são do caixa (sessão, acesso, serviço fora): earningsMessage, na página.
  fallbackMessage: (error: unknown) => string;
}) {
  const [overview, setOverview] = useState<CashOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CashDetailState>>({});
  // Entregas marcadas de cada entregador (chaves das paradas).
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  // Janela de confirmação aberta: o entregador e as entregas (ou todas as em aberto).
  const [receiving, setReceiving] = useState<CashReceiving | null>(null);
  const [tab, setTab] = useState<CashTab>('aberto');
  // Muda depois de confirmar ou desfazer um recebimento e no Atualizar: a aba Recebidas relê a página aberta.
  const [refresh, setRefresh] = useState(0);
  const message = useCallback((error: unknown) => cashErrorText(error, fallbackMessage), [fallbackMessage]);
  // A aba Recebidas só manda a busca e a página: o pedido recusado pede para conferir a busca.
  const listMessage = useCallback((error: unknown) => cashListErrorText(error, fallbackMessage), [fallbackMessage]);
  // Cada leitura da visão ganha um número: resposta de leitura antiga (visão ou conta) é descartada.
  const generation = useRef(0);
  // A confirmação foi recusada porque as entregas em aberto mudaram: ao fechar a janela, a tela relê a visão e a conta.
  const reloadOnClose = useRef(false);

  const readDetail = useCallback(async (driverId: string): Promise<CashDetailState> => {
    try {
      return { status: 'ready', detail: await request<CashDriverDetail>(endpoint + '?entregador=' + encodeURIComponent(driverId)) };
    } catch (reason) {
      return { status: 'error', message: message(reason) };
    }
  }, [request, message]);

  // Lê a visão. Com `reread`, relê também a conta desse entregador, e as duas entram na tela juntas.
  const load = useCallback(async (force: boolean, signal?: AbortSignal, reread?: string) => {
    const current = ++generation.current;
    setLoading(true); setError('');
    try {
      const result = await request<CashOverview>(endpoint + (force ? '?atualizar=1' : ''), { signal });
      if (generation.current !== current) return;
      const fresh = reread ? await readDetail(reread) : null;
      if (generation.current !== current) return;
      setOverview(result);
      // As outras contas são relidas (o efeito abaixo pede de novo a da linha aberta e a da janela).
      setDetails(reread && fresh ? { [reread]: fresh } : {});
    } catch (reason) {
      if (generation.current === current && !signal?.aborted) setError(message(reason));
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [request, message, readDetail]);
  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadDetail = useCallback((driverId: string) => {
    const current = generation.current;
    setDetails(previous => ({ ...previous, [driverId]: { status: 'loading' } }));
    void readDetail(driverId).then(state => {
      if (generation.current === current) setDetails(previous => ({ ...previous, [driverId]: state }));
    });
  }, [readDetail]);
  // A linha aberta e a janela de confirmação pedem a conta do entregador quando a tela ainda não tem.
  useEffect(() => {
    if (!overview) return;
    for (const driverId of new Set([expanded, receiving?.driverId])) {
      if (driverId && !details[driverId]) loadDetail(driverId);
    }
  }, [expanded, receiving, overview, details, loadDetail]);
  // O entregador da janela saiu da visão relida: a janela fecha de vez (não volta sozinha se ele reaparecer) e não relê ao
  // fechar.
  useEffect(() => {
    if (!receiving || !overview || overview.drivers.some(driver => driver.driverId === receiving.driverId)) return;
    reloadOnClose.current = false;
    setReceiving(null);
  }, [receiving, overview]);

  const post = useCallback(async (command: CashCommand, done: string): Promise<CashPostResult> => {
    setBusy(true); setNotice(''); setError('');
    try {
      await request<unknown>(endpoint, { method: 'POST', body: JSON.stringify(command) });
    } catch (reason) {
      setBusy(false);
      const code = (reason as { code?: unknown } | null)?.code;
      return { ok: false, message: message(reason), code: typeof code === 'string' ? code : null };
    }
    // Recebimento confirmado: a janela fecha e a marcação do entregador é limpa.
    const driverId = command.kind === 'receive' ? command.driverId : undefined;
    if (driverId) {
      setReceiving(null);
      setSelections(previous => without(previous, driverId));
    }
    setNotice(done);
    // O POST não devolve a visão: relê a visão (e a conta do entregador que recebeu) antes de liberar os botões, para ninguém
    // confirmar com o em aberto antigo.
    await load(false, undefined, driverId);
    setRefresh(n => n + 1);
    setBusy(false);
    return { ok: true };
  }, [request, load, message]);
  const receive = useCallback(async (command: CashReceiveInput) => {
    const result = await post(command, 'Recebimento confirmado');
    if (result.ok) reloadOnClose.current = false;
    else if (result.code === 'earnings_cash_pending_changed') reloadOnClose.current = true;
    return result;
  }, [post]);
  const voidReceipt = useCallback((receiptId: string, reason: string) => post({ kind: 'void', receiptId, reason }, 'Recebimento desfeito'), [post]);

  const toggle = useCallback((driverId: string) => {
    setExpanded(previous => previous === driverId ? null : driverId);
    // Reabrir a linha depois de um erro lê a conta de novo.
    setDetails(previous => withoutError(previous, driverId));
  }, []);
  const select = useCallback((driverId: string, stopKeys: string[], on: boolean) => setSelections(previous => cashMark(previous, driverId, stopKeys, on)), []);
  const clear = useCallback((driverId: string) => setSelections(previous => without(previous, driverId)), []);
  const openReceive = useCallback((driverId: string, stopKeys: string[] | 'all') => {
    setReceiving({ driverId, stopKeys });
    setDetails(previous => withoutError(previous, driverId));
  }, []);
  const retryReceive = useCallback(() => {
    if (receiving) setDetails(previous => withoutError(previous, receiving.driverId));
  }, [receiving]);
  const closeReceive = useCallback(() => {
    const driverId = receiving?.driverId;
    setReceiving(null);
    if (!reloadOnClose.current || !driverId) return;
    reloadOnClose.current = false;
    void load(false, undefined, driverId).then(() => setRefresh(n => n + 1));
  }, [receiving, load]);

  const listed = overview ? cashOpenDrivers(overview.drivers).length : 0;
  const receivingDriver = receiving && overview ? overview.drivers.find(driver => driver.driverId === receiving.driverId) ?? null : null;

  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-3xl font-bold tracking-tight"><HandCoins className="size-8" aria-hidden="true" />Fechamento de caixa</h2>
        <p className="text-muted-foreground">Dinheiro que os entregadores receberam nas entregas. Marque o que foi repassado e confirme.</p>
      </div>
      <div className="ml-auto flex items-center gap-3">
        {overview?.updatedAt && <span className="text-xs text-muted-foreground">{'Atualizado às ' + cashClock(overview.updatedAt)}</span>}
        <Button type="button" variant="outline" className="h-10 gap-2" disabled={loading || busy}
          onClick={() => { setNotice(''); void load(true).then(() => setRefresh(n => n + 1)); }}>
          <RefreshCw className={'size-4 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />Atualizar</Button>
      </div>
    </div>

    {notice && <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
      <CircleCheck className="size-4" aria-hidden="true" />{notice}</p>}
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
      <span className="flex items-center gap-2"><TriangleAlert className="size-4 text-destructive" aria-hidden="true" />{error}</span>
      {!overview && <Button variant="outline" size="sm" onClick={() => void load(false)}>Tentar novamente</Button>}
    </div>}
    {!overview && !error && <p role="status" className="text-sm text-muted-foreground">Carregando o caixa…</p>}

    {overview && <Tabs value={tab} onValueChange={value => setTab(value as CashTab)} className="flex flex-col gap-6">
      <TabsList className="self-start">
        <TabsTrigger value="aberto" className="gap-2 px-4">Em aberto<span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{listed}</span></TabsTrigger>
        <TabsTrigger value="recebidas" className="px-4">Recebidas</TabsTrigger>
      </TabsList>
      <TabsContent value="aberto" className="mt-0"><div className="flex flex-col gap-6">
        <CashOpenView overview={overview} query={query} expanded={expanded} details={details} selections={selections} busy={busy}
          onQuery={setQuery} onToggle={toggle} onSelect={select} onClear={clear} onReceive={openReceive} />
      </div></TabsContent>
      <TabsContent value="recebidas" className="mt-0"><div className="flex flex-col gap-5">
        <CashReceiptsTab request={request} message={listMessage} refresh={refresh} startDay={overview.startDay} today={overview.today} canVoid={canVoid} busy={busy} onVoid={voidReceipt} />
      </div></TabsContent>
    </Tabs>}

    {overview && <CashReceiveDialog receiving={receiving} driver={receivingDriver} ledger={receiving ? details[receiving.driverId] : undefined}
      startDay={overview.startDay} today={overview.today} busy={busy} onClose={closeReceive} onRetry={retryReceive} post={receive} />}
  </div>;
}
