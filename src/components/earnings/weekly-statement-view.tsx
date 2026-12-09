import type { ReactNode } from 'react';
import { CircleCheck, CircleDashed, CircleX, MapPin, MessageSquare } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { foldText, statementRules, WEEKLY_POLICY_V1, type WeeklyStatement, type WeeklyStopResult } from '@/lib/earnings/weekly';
import { WEEKLY_RULE_V1, type WeeklyRuleDefinition } from '@/lib/earnings/weekly-rule';
import { weeklyBandLabel } from '@/lib/earnings/weekly-rule-diff';
import { weeklyStopSituation, type WeeklyStopDetail, type WeeklyStopSituation } from '@/lib/earnings/weekly-contract';

const outcomeTone: Record<WeeklyStopSituation['outcome'], string> = {
  delivered: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  failed: 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200',
  open: 'bg-muted text-muted-foreground',
};
const outcomeIcon = { delivered: CircleCheck, failed: CircleX, open: CircleDashed } as const;
const warn = 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
const warnText = 'font-medium text-amber-700 dark:text-amber-300';
const feeReasonText: Record<string, string> = {
  missing_distance: 'Distância a medir',
  city_not_in_policy: 'Cidade fora da tabela',
  manual: 'Taxa manual',
};

export function weeklyDayLabel(date: string) {
  return date.slice(8, 10) + '/' + date.slice(5, 7);
}
export function km(meters: number | null) {
  return meters === null ? '–' : (meters / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' km';
}
export function percent(basisPoints: number | null) {
  return basisPoints === null ? '–' : (basisPoints / 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';
}
function Row({ label, hint, value, strong, minus }: { label: string; hint?: string; value: string; strong?: boolean; minus?: boolean }) {
  return <div className={'flex justify-between gap-3 py-2 ' + (strong ? 'border-t-2 border-foreground font-semibold' : 'border-t first:border-t-0')}>
    <div className="flex min-w-0 flex-col"><span>{label}</span>{hint && <small className="text-xs text-muted-foreground">{hint}</small>}</div>
    <div className={'whitespace-nowrap text-right font-mono tabular-nums ' + (minus ? 'text-destructive' : '')}>{value}</div>
  </div>;
}

// Situação da parada numa célula: resultado da entrega no app (cor), motivo da falha e o efeito na taxa.
export function StopNotes({ stop }: { stop: WeeklyStopResult }) {
  const situation = weeklyStopSituation(stop);
  const Icon = outcomeIcon[situation.outcome];
  const pendingFee = stop.payable && stop.feeReason && (stop.feeCents === null || stop.feeReason === 'manual')
    ? { text: feeReasonText[stop.feeReason] ?? 'Taxa a confirmar', warn: stop.feeCents === null } : null;
  return <div className="flex flex-col items-start gap-0.5">
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span className={'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ' + outcomeTone[situation.outcome]}>
        <Icon className="size-3" aria-hidden="true" />{situation.label}</span>
      {situation.reason && <span className="text-xs font-medium text-red-800 dark:text-red-200">{situation.reason}</span>}
    </div>
    {situation.detail && <span className={'text-[11px] ' + (situation.warn ? warnText : 'text-muted-foreground')}>{situation.detail}</span>}
    {pendingFee && <span className={'text-[11px] ' + (pendingFee.warn ? warnText : 'text-muted-foreground')}>{pendingFee.text}</span>}
    {stop.distanceNeedsReview && <span className={'text-[11px] ' + warnText}>Distância a conferir</span>}
  </div>;
}

// Nomes de cidades em lista corrida: "A, B e C".
export function cityList(names: string[]) {
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1] : names[0] ?? '';
}


// Tabela de taxas e regras do cálculo, usada no extrato do entregador e na aba "Regras" do financeiro.
export function WeeklyRules({ rule = WEEKLY_RULE_V1 }: { rule?: WeeklyRuleDefinition }) {
  const distanceNames = rule.distanceCities.map(city => city.name);
  const bonus = displayCents(rule.weeklyBonusCents);
  const rows: [string, number][] = [
    ...(distanceNames.length ? rule.distanceBands.map((band, index) => [weeklyBandLabel(rule.distanceBands, index), band.cents] as [string, number]) : []),
    ...rule.fixedCityFees.map(group => [cityList(group.cities.map(city => city.name)), group.cents] as [string, number]),
  ];
  return <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {rows.map(([label, cents]) =>
          <div key={label} className="flex justify-between gap-2 rounded-lg bg-muted px-3 py-1.5"><span>{label}</span><b className="font-mono">{displayCents(cents)}</b></div>)}
      </div>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {distanceNames.length > 0 && <li>Distância medida no Google Maps, modo moto, da loja até o ponto do cliente usado na rota (rota mais curta). As faixas por distância valem para {cityList(distanceNames)}.</li>}
        <li>Entrega em cidade fora da tabela fica sem taxa até o financeiro definir.</li>
        <li>Cada entrega conta no dia planejado da rota, mesmo que o entregador a conclua em outro dia.</li>
        <li>Ajuda de custo de {displayCents(rule.allowancePerDayCents)} por dia com ao menos uma entrega paga, independente do número de rotas. Dia sem entrega feita não tem ajuda.</li>
        <li>Bônus de {bonus} por semana quando {Math.round(rule.bonusTargetBasisPoints / 100)}% ou mais das entregas são realizadas. Com menos de {rule.bonusBaseDays} dias trabalhados, o bônus é proporcional ({bonus} ÷ {rule.bonusBaseDays} × dias).</li>
        <li>Se o entregador foi até o local, a taxa é paga mesmo com cliente ausente ou recusa, e não conta como falha. Falha é a entrega não realizada em que o entregador não foi até o local. Canceladas ou por culpa do cliente ou do vendedor ficam fora da conta.</li>
        <li>Um pedido só gera taxa uma vez, mesmo que volte para outra rota.</li>
      </ul>
  </div>;
}

// Só parada de cidade cobrada por distância (na regra da semana) tem trajeto a conferir.
export function stopOnDistanceMap(stop: WeeklyStopResult, rule: WeeklyRuleDefinition = WEEKLY_RULE_V1) {
  const city = stop.city ? foldText(stop.city) : '';
  return !!city && rule.distanceCities.some(item => foldText(item.name) === city);
}

export function WeeklyStatementView({ statement, title, frozen, stopActions, stopDetails, onShowMap, footer, rule }: {
  statement: WeeklyStatement;
  // Regra da semana para a seção "Como o valor é calculado" (sem ela, a versão 1).
  rule?: WeeklyRuleDefinition;
  title: string;
  frozen: boolean;
  // Menu de ações da parada (três pontos), na última coluna da linha.
  stopActions?: (stop: WeeklyStopResult) => ReactNode;
  // Cliente, endereço completo e observação do entregador: só a tela do financeiro passa.
  stopDetails?: Record<string, WeeklyStopDetail>;
  // Botão "Ver no mapa" (trajeto da loja até a parada): só a tela do financeiro passa.
  onShowMap?: (stop: WeeklyStopResult) => void;
  footer?: ReactNode;
}) {
  const t = statement.totals;
  const policy = statementRules(statement);
  const target = Math.round(policy.bonusTargetBasisPoints / 100);
  const banner = statement.provisional
    ? `Extrato provisório: ${t.pendingFees} entrega(s) sem taxa definida e ${t.unknownVisits} falha(s) sem confirmar se o entregador foi até o local. O saldo muda quando forem fechadas.`
    : frozen ? `Extrato fechado. Rotas de ${weeklyDayLabel(statement.weekStart)} a ${weeklyDayLabel(statement.weekEnd)}.`
      : 'Prévia: a semana ainda não foi fechada pelo financeiro.';
  return <div className="mx-auto flex max-w-3xl flex-col gap-4">
    <header className="flex flex-col gap-1">
      <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Sol de Maria · Extrato semanal de entregas</span>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">Semana de {weeklyDayLabel(statement.weekStart)} a {weeklyDayLabel(statement.weekEnd)} · {t.daysWorked} dia(s) trabalhado(s) · origem: {WEEKLY_POLICY_V1.originAddress}</p>
    </header>
    <p role="status" className={'rounded-lg px-3 py-2 text-sm ' + (statement.provisional ? warn : 'bg-muted text-muted-foreground')}>{banner}</p>

    <section aria-labelledby="weekly-balance" className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <span id="weekly-balance" className="font-semibold">Saldo a receber</span>
        <span className="font-mono text-3xl font-semibold tabular-nums text-primary">{displayCents(t.balanceCents)}</span>
        {t.pendingFees > 0 && <span className="w-full text-xs text-muted-foreground">Soma sem as taxas de {t.pendingFees} entrega(s) que aguardam confirmação.</span>}
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[[String(t.realized), 'Entregas realizadas'], [String(t.failures), 'Falhas'], [String(t.cancelled), 'Cancelada / culpa do cliente'],
          [percent(t.realizedBasisPoints), `Realizadas (meta ${target}%)`]].map(([value, label]) =>
          <div key={label} className="flex flex-col-reverse rounded-lg bg-muted p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-mono text-xl font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      <div className="flex flex-col">
        <Row label="Taxas de entrega" hint={`${t.realized - t.pendingFees} entregas com taxa definida`} value={displayCents(t.feesCents)} />
        <Row label="Ajuda de custo" hint={`${t.daysWorked} dia(s) × ${displayCents(policy.allowancePerDayCents)}`} value={displayCents(t.allowanceCents)} />
        <Row label="Bônus de entregas realizadas" value={displayCents(t.bonusCents)} hint={t.targetMet
          ? `Meta de ${target}% atingida (${percent(t.realizedBasisPoints)}). Proporcional: ${displayCents(policy.weeklyBonusCents)} ÷ ${policy.bonusBaseDays} dias × ${t.bonusDays} dia(s).`
          : `Meta de ${target}% não atingida (${percent(t.realizedBasisPoints)}).`} />
        <Row label="Total bruto" value={displayCents(t.grossCents)} strong />
        {statement.advances.map(advance => <Row key={advance.id} label="Adiantamento" hint={weeklyDayLabel(advance.paidOn) + (advance.note ? ' · ' + advance.note : '')} value={'− ' + displayCents(advance.cents)} minus />)}
        <Row label="Saldo a receber" value={displayCents(t.balanceCents)} strong />
      </div>
    </section>

    {statement.days.map(day => <section key={day.date} aria-labelledby={'weekly-day-' + day.date} className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3">
        <h3 id={'weekly-day-' + day.date} className="font-semibold">{day.weekday}, {weeklyDayLabel(day.date)}</h3>
        <span className="font-mono text-xs text-muted-foreground">Rota {day.routeCodes.join(', ')}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground">
            <th className="border-b py-2 pl-4 pr-2 font-medium">Pedido Lunna</th><th className="border-b px-2 py-2 font-medium">{stopDetails ? 'Cliente e local' : 'Local'}</th>
            <th className="border-b px-2 py-2 text-right font-medium">Distância</th><th className={'border-b py-2 pl-2 text-right font-medium ' + (stopActions ? 'pr-2' : 'pr-4')}>Taxa</th>
            {stopActions && <th className="border-b py-2 pr-2"><span className="sr-only">Ações</span></th>}
          </tr></thead>
          <tbody>{day.stops.map(stop => {
            const detail = stopDetails?.[stop.stopKey];
            const place = [stop.neighborhood, stop.city].filter(Boolean).join(', ') || 'Endereço sem cidade';
            return <tr key={stop.stopKey} className="align-top">
              <td className="whitespace-nowrap border-b py-2 pl-4 pr-2 font-mono text-xs">{stop.orderNumber ?? '–'}</td>
              <td className="border-b px-2 py-2">
                {detail?.customerName && <span className="block font-medium">{detail.customerName}</span>}
                <span className={'block ' + (detail ? 'text-xs text-muted-foreground' : '')}>{detail?.address ?? place}</span>
                {onShowMap && stopOnDistanceMap(stop, rule) && <button type="button" onClick={() => onShowMap(stop)}
                  className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline"
                  aria-label={'Ver no mapa o trajeto até ' + (stop.orderNumber ?? 'a parada')}>
                  <MapPin className="size-3.5" aria-hidden="true" /> Ver no mapa
                </button>}
                {detail?.driverNotes && <p className="mt-1.5 flex gap-1.5 rounded-md bg-muted px-2 py-1.5 text-xs text-muted-foreground">
                  <MessageSquare className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="whitespace-pre-wrap"><span className="text-foreground">Observação do entregador:</span> {detail.driverNotes}</span>
                </p>}
                <StopNotes stop={stop} />
              </td>
              <td className="whitespace-nowrap border-b px-2 py-2 text-right font-mono tabular-nums">{km(stop.distanceMeters)}</td>
              <td className={'whitespace-nowrap border-b py-2 pl-2 text-right font-mono tabular-nums ' + (stopActions ? 'pr-2' : 'pr-4')}>{stop.payable && stop.feeCents === null ? 'a confirmar' : displayCents(stop.feeCents ?? 0)}</td>
              {stopActions && <td className="w-10 border-b py-1 pr-2 text-right">{stopActions(stop)}</td>}
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-b-xl bg-muted px-4 py-3 text-sm">
        <span>{day.realized} realizada(s){day.failures ? `, ${day.failures} falha(s)` : ''}{day.cancelled ? `, ${day.cancelled} cancelada(s)` : ''}{day.open ? `, ${day.open} sem resultado` : ''}</span><span />
        <span>Taxas do dia{day.pendingFees ? ` (${day.pendingFees} a confirmar)` : ''}</span><span className="text-right font-mono tabular-nums">{displayCents(day.feesCents)}</span>
        <span>Ajuda de custo</span><span className="text-right font-mono tabular-nums">{displayCents(day.allowanceCents)}</span>
        <span className="font-semibold">Total do dia</span><span className="text-right font-mono font-semibold tabular-nums">{displayCents(day.totalCents)}</span>
      </div>
    </section>)}

    <section aria-labelledby="weekly-rules" className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
      <h2 id="weekly-rules" className="font-semibold">Como o valor é calculado</h2>
      <WeeklyRules rule={rule} />
    </section>
    {footer}
    <footer className="text-xs text-muted-foreground">Pedidos identificados só pelo número. Valores em reais.</footer>
  </div>;
}
