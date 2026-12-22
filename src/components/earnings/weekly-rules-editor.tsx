'use client';
// Regras do fechamento semanal (aba "Fechamento semanal" de Regras de ganhos): o financeiro edita um rascunho a partir da
// última versão, escolhe a semana em que passa a valer e publica uma versão nova. Cidades vêm da lista do IBGE.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange, Calculator, GitCompare, History, Info, Lock, MapPinned, PencilLine, Plus, RefreshCw, Ruler, Store, Trash2, Upload, Wallet,
} from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { displayCents } from '@/lib/driver-statement';
import { stopFee, WEEKLY_POLICY_V1 } from '@/lib/earnings/weekly';
import { parseKmToMeters, parseReaisToCents } from '@/lib/earnings/weekly-money';
import {
  MAX_RULE_BANDS, MAX_RULE_BONUS_CENTS, MAX_RULE_FEE_CENTS, MAX_RULE_GROUPS, firstRuleWeek, policyFromRule, WEEKLY_RULE_V1, weeklyRuleDefinitionSchema,
  weeklyRuleProblems, type WeeklyCity, type WeeklyRuleDefinition, type WeeklyRulesState, type WeeklyRuleVersion,
} from '@/lib/earnings/weekly-rule';
import { bonusPerDayText, weeklyBandLabel, weeklyRuleChanges } from '@/lib/earnings/weekly-rule-diff';
import { cn } from '@/lib/utils';
import { CityPicker } from './city-picker';
import { earningsMessage } from './earnings-shell';
import { weekLabel, WeekPicker } from './week-picker';
import type { WeeklyRequest } from './weekly-closing-screen';
import { weeklyDayLabel } from './weekly-statement-view';

const endpoint = '/api/financeiro/regras/semanal';
const ruleMessages: Record<string, string> = {
  earnings_weekly_rule_conflict: 'Outra pessoa publicou uma versão enquanto você editava. Recarregue para ver a versão nova antes de publicar.',
  earnings_invalid_weekly_rule_past_week: 'Essa semana não aceita regra nova. Escolha a semana atual ou uma posterior.',
  earnings_weekly_rule_closed_conflict: 'Já há entregador fechado nessa semana ou depois dela. Escolha uma semana posterior.',
  earnings_invalid_weekly_rule: 'Confira os campos da regra.',
  earnings_weekly_paused: 'O fechamento semanal está desligado para esta operação.',
  earnings_weekly_not_found: 'O fechamento semanal está desligado.',
};
function ruleMessage(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code && ruleMessages[code] ? ruleMessages[code] : earningsMessage(error);
}

type Draft = {
  distanceCities: WeeklyCity[];
  bands: { km: string; reais: string }[];
  groups: { key: number; reais: string; cities: WeeklyCity[] }[];
  allowance: string; bonus: string; target: string; baseDays: string;
};
let nextGroupKey = 1;
const reaisText = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
const kmText = (meters: number) => String(meters / 1000).replace('.', ',');

function draftFrom(rule: WeeklyRuleDefinition): Draft {
  return {
    distanceCities: rule.distanceCities.map(city => ({ ...city })),
    bands: rule.distanceBands.map(band => ({ km: band.maxMeters === null ? '' : kmText(band.maxMeters), reais: reaisText(band.cents) })),
    groups: rule.fixedCityFees.map(group => ({ key: nextGroupKey++, reais: reaisText(group.cents), cities: group.cities.map(city => ({ ...city })) })),
    allowance: reaisText(rule.allowancePerDayCents), bonus: reaisText(rule.weeklyBonusCents),
    target: String(rule.bonusTargetBasisPoints / 100).replace('.', ','), baseDays: String(rule.bonusBaseDays),
  };
}

type Built = { rule: WeeklyRuleDefinition | null; errors: Record<string, string> };

// Rascunho para regra. Erros por campo, na língua de quem preenche; a regra só sai quando tudo está certo.
function buildWeeklyRule(draft: Draft): Built {
  const errors: Record<string, string> = {};
  const money = (key: string, text: string, max: number) => {
    const cents = parseReaisToCents(text);
    if (cents === null || cents > max) { errors[key] = 'Informe o valor em reais, como 12,00.'; return 0; }
    return cents;
  };
  const distanceBands = draft.bands.map((band, index) => {
    const last = index === draft.bands.length - 1;
    const meters = last ? null : parseKmToMeters(band.km);
    if (!last && (meters === null || meters < 100 || meters > 200_000)) errors['band-km-' + index] = 'Informe os km, como 7 ou 7,5.';
    return { maxMeters: meters, cents: money('band-reais-' + index, band.reais, MAX_RULE_FEE_CENTS) };
  });
  const fixedCityFees = draft.groups.map((group, index) => {
    if (!group.cities.length) errors['group-cities-' + index] = 'Escolha ao menos uma cidade ou tire o grupo.';
    return { cents: money('group-reais-' + index, group.reais, MAX_RULE_FEE_CENTS), cities: group.cities };
  });
  const target = Number(draft.target.trim().replace(',', '.'));
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(draft.target.trim()) || target < 1 || target > 100) errors.target = 'Informe uma porcentagem de 1 a 100.';
  const baseDays = Number(draft.baseDays.trim());
  if (!/^\d$/.test(draft.baseDays.trim()) || baseDays < 1 || baseDays > 7) errors.baseDays = 'Informe de 1 a 7 dias.';
  const rule: WeeklyRuleDefinition = {
    distanceCities: draft.distanceCities, distanceBands, fixedCityFees,
    allowancePerDayCents: money('allowance', draft.allowance, MAX_RULE_FEE_CENTS),
    weeklyBonusCents: money('bonus', draft.bonus, MAX_RULE_BONUS_CENTS),
    bonusTargetBasisPoints: Math.round(target * 100), bonusBaseDays: baseDays,
  };
  for (const problem of weeklyRuleProblems(rule)) {
    if (problem.code === 'band_order') errors['band-km-' + problem.path[1]] ??= 'Precisa ser maior que o limite da faixa de cima.';
    if (problem.code === 'city_repeated') errors.cities = `${problem.city} está em mais de um lugar. Deixe cada cidade em uma lista só.`;
  }
  if (Object.keys(errors).length) return { rule: null, errors };
  const parsed = weeklyRuleDefinitionSchema.safeParse(rule);
  return parsed.success ? { rule: parsed.data, errors } : { rule: null, errors: { form: 'Confira os valores da regra.' } };
}

// Sugestão ao abrir: a semana atual. Começar numa semana passada ainda aberta é escolha de quem publica.
function suggestedWeek(state: WeeklyRulesState) {
  const first = firstRuleWeek(state);
  return first > state.currentWeek ? first : state.currentWeek;
}

function FieldError({ text }: { text?: string }) {
  return text ? <p className="text-xs text-destructive">{text}</p> : null;
}

function UnitInput({ id, value, onChange, prefix, suffix, error, label, className }: {
  id: string; value: string; onChange: (value: string) => void; prefix?: string; suffix?: string; error?: string; label: string; className?: string;
}) {
  return <div className={cn('flex h-10 items-center rounded-md border bg-background px-3 text-sm focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1',
    error && 'border-destructive', className)}>
    {prefix && <span className="mr-2 text-muted-foreground">{prefix}</span>}
    <input id={id} aria-label={label} aria-invalid={!!error} inputMode="decimal" value={value} onChange={event => onChange(event.target.value)}
      className="w-full min-w-0 bg-transparent tabular-nums outline-none" />
    {suffix && <span className="ml-2 text-muted-foreground">{suffix}</span>}
  </div>;
}

// Faixas de distância em escala, com o valor de cada uma em cima.
function DistanceRuler({ bands }: { bands: WeeklyRuleDefinition['distanceBands'] }) {
  const limits = bands.map(band => band.maxMeters).filter((value): value is number => value !== null);
  const cap = (limits.length ? Math.max(...limits) : 0) + 8000;
  const shades = ['bg-primary/20', 'bg-primary/40', 'bg-primary/60', 'bg-primary/80'];
  let from = 0;
  return <div className="flex gap-0.5" aria-hidden="true">{bands.map((band, index) => {
    const to = band.maxMeters ?? cap;
    const width = Math.max((to - from) / cap * 100, 8);
    from = to;
    return <div key={index} style={{ width: width + '%' }}>
      <div className="mb-1 text-center text-xs font-semibold tabular-nums">{displayCents(band.cents)}</div>
      <div className={cn('h-3', shades[index % shades.length], index === 0 && 'rounded-l-full', band.maxMeters === null && 'rounded-r-full')} />
      <div className="mt-1 flex justify-between text-[11px] tabular-nums text-muted-foreground">
        <span>{index === 0 ? '0' : ''}</span><span>{band.maxMeters === null ? 'mais' : kmText(band.maxMeters) + ' km'}</span>
      </div>
    </div>;
  })}</div>;
}

function Section({ icon, title, description, children, footer }: {
  icon: React.ReactNode; title: string; description: string; children: React.ReactNode; footer?: React.ReactNode;
}) {
  return <section className="rounded-lg border bg-card shadow-sm">
    <div className="flex items-start gap-3 border-b p-5">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">{icon}</div>
      <div><h3 className="font-semibold">{title}</h3><p className="text-sm text-muted-foreground">{description}</p></div>
    </div>
    {children}
    {footer}
  </section>;
}

function VersionsDialog({ open, onOpenChange, state, onUse }: {
  open: boolean; onOpenChange: (open: boolean) => void; state: WeeklyRulesState; onUse: (version: WeeklyRuleVersion) => void;
}) {
  const inForce = state.versions.find(item => item.effectiveWeek <= state.currentWeek);
  const when = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>Versões das regras</DialogTitle>
        <DialogDescription>Cada semana usa a versão mais nova entre as que começam nela ou antes.</DialogDescription>
      </DialogHeader>
      <ul className="max-h-[60vh] divide-y overflow-y-auto">
        {state.versions.map((version, index) => {
          const previous = state.versions[index + 1];
          const changes = version.definition && previous?.definition ? weeklyRuleChanges(previous.definition, version.definition) : [];
          const badge = version === inForce ? 'Em vigor' : version.effectiveWeek > state.currentWeek ? 'Agendada' : 'Anterior';
          return <li key={version.version} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">Versão {version.version}</span>
              <span className={cn('rounded-full px-2 py-0.5 text-xs', badge === 'Em vigor' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-muted text-muted-foreground')}>{badge}</span>
              {version.definition && <Button type="button" variant="ghost" size="sm" className="ml-auto h-8" onClick={() => onUse(version)}>Usar como base do rascunho</Button>}
            </div>
            <p className="text-muted-foreground">Vale a partir da semana de {weekLabel(version.effectiveWeek)}.
              {' '}{version.actorName ? 'Publicada por ' + version.actorName + ' em ' + when.format(new Date(version.createdAt)) + '.' : 'Valores iniciais do fechamento.'}</p>
            {changes.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs">{changes.slice(0, 6).map(change => <li key={change}>{change}</li>)}
              {changes.length > 6 && <li>e mais {changes.length - 6} mudança(s)</li>}</ul>}
            {!version.definition && <p className="text-xs text-destructive">Esta versão não passa nas regras atuais e não pode ser usada de base.</p>}
          </li>;
        })}
      </ul>
    </DialogContent>
  </Dialog>;
}

export function WeeklyRulesEditor({ request }: { request: WeeklyRequest }) {
  const [state, setState] = useState<WeeklyRulesState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [effectiveWeek, setEffectiveWeek] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [history, setHistory] = useState(false);
  const [simCity, setSimCity] = useState('');
  const [simKm, setSimKm] = useState('9,4');

  const reset = useCallback((next: WeeklyRulesState) => {
    setDraft(draftFrom(next.versions[0]?.definition ?? WEEKLY_RULE_V1));
    setEffectiveWeek(suggestedWeek(next));
  }, []);
  const load = useCallback(() => {
    setLoadError(''); setError('');
    request<WeeklyRulesState>(endpoint).then(next => { setState(next); reset(next); }).catch(failure => setLoadError(ruleMessage(failure)));
  }, [request, reset]);
  useEffect(() => { load(); }, [load]);

  const latest = state?.versions[0] ?? null;
  const base = latest?.definition ?? WEEKLY_RULE_V1;
  const inForce = state?.versions.find(item => item.effectiveWeek <= state.currentWeek) ?? null;
  const scheduled = state && latest && latest.effectiveWeek > state.currentWeek ? latest : null;
  const minWeek = state ? firstRuleWeek(state) : '';
  const startsInPast = !!state && !!effectiveWeek && effectiveWeek < state.currentWeek;
  const built = useMemo(() => draft ? buildWeeklyRule(draft) : { rule: null, errors: {} }, [draft]);
  const changes = useMemo(() => built.rule ? weeklyRuleChanges(base, built.rule) : [], [built.rule, base]);
  // Rascunho com campo errado ou com alguma diferença da última versão.
  const dirty = !!draft && (!built.rule || changes.length > 0);
  const nextVersion = (latest?.version ?? 0) + 1;
  const canPublish = !!built.rule && changes.length > 0 && !!effectiveWeek && effectiveWeek >= minWeek && !busy;

  function update(patch: Partial<Draft>) {
    setDraft(previous => previous ? { ...previous, ...patch } : previous); setNotice(''); setError('');
  }
  // Onde a cidade já está, para a busca não deixar pôr a mesma cidade em dois lugares.
  const placeOf = useCallback((city: WeeklyCity) => {
    if (!draft) return null;
    if (draft.distanceCities.some(item => item.code === city.code)) return 'cobrada por distância';
    const group = draft.groups.find(item => item.cities.some(entry => entry.code === city.code));
    return group ? 'no grupo de R$ ' + group.reais : null;
  }, [draft]);

  async function publish() {
    if (!built.rule || !state) return;
    setBusy(true); setError('');
    try {
      const next = await request<WeeklyRulesState>(endpoint, { method: 'POST', body: JSON.stringify({
        expectedVersion: latest?.version ?? 0, effectiveWeek, definition: built.rule,
      }) });
      setState(next); reset(next);
      setNotice(`Versão ${next.versions[0]?.version ?? nextVersion} publicada. Vale a partir da semana de ${weekLabel(effectiveWeek)}.`);
    } catch (failure) { setError(ruleMessage(failure)); }
    finally { setBusy(false); setConfirming(false); }
  }

  if (loadError) return <div className="space-y-3 rounded-lg border bg-card p-5 text-sm">
    <p role="alert" className="text-destructive">{loadError}</p>
    <Button type="button" variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 size-4" aria-hidden="true" />Tentar de novo</Button>
  </div>;
  if (!state || !draft) return <p role="status" className="text-sm text-muted-foreground">Carregando regras…</p>;

  const simulationRule = built.rule ?? base;
  const allCities = [...draft.distanceCities, ...draft.groups.flatMap(group => group.cities)];
  const simName = allCities.find(city => city.code === simCity)?.name ?? (simCity === 'outside' ? 'Cidade fora da tabela' : allCities[0]?.name ?? 'Cidade fora da tabela');
  const simMeters = parseKmToMeters(simKm);
  const simulated = stopFee({ city: simName, distanceMeters: simMeters }, policyFromRule(0, simulationRule));
  const simWhy = simulated.reason === 'fixed_city' ? 'Taxa fixa da cidade'
    : simulated.reason === 'city_not_in_policy' ? 'Cidade fora da tabela: o financeiro define a taxa no fechamento'
      : simulated.reason === 'missing_distance' ? 'Informe a distância'
        : 'Faixa: ' + weeklyBandLabel(simulationRule.distanceBands, simulationRule.distanceBands.findIndex(band => band.maxMeters === null || (simMeters ?? 0) <= band.maxMeters)).toLowerCase();

  return <div className="flex flex-col gap-5">
    <div className="flex flex-wrap items-center gap-3">
      <div className="space-y-0.5 text-sm">
        <p className="flex items-center gap-2 font-medium"><span className="size-2 rounded-full bg-accent" aria-hidden="true" />
          {inForce ? `Versão ${inForce.version} em vigor desde a semana de ${weekLabel(inForce.effectiveWeek)}` : 'Valores iniciais, sem versão publicada'}</p>
        {scheduled && scheduled !== inForce && <p className="text-muted-foreground">Versão {scheduled.version} agendada para a semana de {weekLabel(scheduled.effectiveWeek)}.</p>}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button type="button" variant="outline" className="gap-2" disabled={!state.versions.length} onClick={() => setHistory(true)}>
          <History className="size-4" aria-hidden="true" />Versões anteriores</Button>
        <Button type="button" className="gap-2" disabled={!canPublish} onClick={() => setConfirming(true)}>
          <Upload className="size-4" aria-hidden="true" />Publicar versão {nextVersion}</Button>
      </div>
    </div>

    {notice && <p role="status" className="rounded-lg border border-accent/40 bg-accent/10 px-4 py-3 text-sm">{notice}</p>}
    {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</p>}
    {dirty && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
      <PencilLine className="size-4 text-primary" aria-hidden="true" />
      <p><span className="font-medium">Rascunho da versão {nextVersion}.</span> Nada muda no fechamento até você publicar.</p>
      <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => { reset(state); setNotice(''); setError(''); }}>Descartar rascunho</Button>
    </div>}

    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col gap-6">
        <Section icon={<Ruler className="size-4" aria-hidden="true" />} title="Cidades cobradas por distância"
          description="A taxa sai da distância de moto entre a loja e o ponto da entrega na rota.">
          <div className="grid gap-6 p-5 lg:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="rule-distance-cities">Cidades</Label>
              <CityPicker id="rule-distance-cities" label="Cidades cobradas por distância" cities={draft.distanceCities}
                onChange={cities => update({ distanceCities: cities })} placeOf={placeOf} disabled={busy} />
              <FieldError text={built.errors.cities} />
              <p className="flex items-start gap-2 pt-1 text-xs text-muted-foreground"><Store className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                Saída da loja: {WEEKLY_POLICY_V1.originAddress}. A loja não é trocada por aqui, porque isso obriga a medir de novo todos os endereços.</p>
            </div>
            <div className="space-y-3">
              <p className="text-sm font-medium">Faixas de distância</p>
              {built.rule && <DistanceRuler bands={built.rule.distanceBands} />}
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-1.5 font-medium">Distância</th><th className="w-36 pb-1.5 font-medium">Taxa</th><th className="w-9" /></tr></thead>
                <tbody>{draft.bands.map((band, index) => {
                  const last = index === draft.bands.length - 1;
                  const previous = index > 0 ? draft.bands[index - 1].km : '';
                  const editBand = (patch: Partial<Draft['bands'][number]>) => update({ bands: draft.bands.map((item, key) => key === index ? { ...item, ...patch } : item) });
                  return <tr key={index} className="border-t align-top">
                    <td className="py-2 pr-2">{last
                      ? <p className="pt-2.5">{draft.bands.length === 1 ? 'Qualquer distância' : `Acima de ${previous || '…'} km`}</p>
                      : <div className="space-y-1"><div className="flex items-center gap-2">
                          <span className="w-28 shrink-0">{index === 0 ? 'Até' : `Acima de ${previous || '…'} até`}</span>
                          <UnitInput id={'band-km-' + index} label={`Limite da faixa ${index + 1} em km`} value={band.km} suffix="km" className="w-28"
                            error={built.errors['band-km-' + index]} onChange={value => editBand({ km: value })} />
                        </div><FieldError text={built.errors['band-km-' + index]} /></div>}</td>
                    <td className="py-2"><UnitInput id={'band-reais-' + index} label={`Taxa da faixa ${index + 1}`} value={band.reais} prefix="R$"
                      error={built.errors['band-reais-' + index]} onChange={value => editBand({ reais: value })} />
                      <FieldError text={built.errors['band-reais-' + index]} /></td>
                    <td className="py-2 text-right">{!last && <Button type="button" variant="ghost" size="icon" aria-label={`Tirar faixa ${index + 1}`}
                      onClick={() => update({ bands: draft.bands.filter((_, key) => key !== index) })}><Trash2 className="size-4" aria-hidden="true" /></Button>}</td>
                  </tr>;
                })}</tbody>
              </table>
              <Button type="button" variant="ghost" size="sm" className="gap-1.5 text-primary" disabled={draft.bands.length >= MAX_RULE_BANDS}
                onClick={() => {
                  const lastLimit = parseKmToMeters(draft.bands[draft.bands.length - 2]?.km ?? '') ?? 0;
                  const open = draft.bands[draft.bands.length - 1];
                  update({ bands: [...draft.bands.slice(0, -1), { km: kmText(lastLimit + 5000), reais: open.reais }, open] });
                }}><Plus className="size-4" aria-hidden="true" />Adicionar faixa</Button>
            </div>
          </div>
        </Section>

        <Section icon={<MapPinned className="size-4" aria-hidden="true" />} title="Cidades com taxa fixa"
          description="Valor único por entrega, seja qual for a distância. Cada cidade fica em uma lista só."
          footer={<div className="flex flex-wrap items-center gap-4 border-t p-5">
            <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={draft.groups.length >= MAX_RULE_GROUPS}
              onClick={() => update({ groups: [...draft.groups, { key: nextGroupKey++, reais: '', cities: [] }] })}><Plus className="size-4" aria-hidden="true" />Adicionar grupo de cidades</Button>
            <p className="flex items-center gap-2 text-xs text-muted-foreground"><Info className="size-3.5 shrink-0" aria-hidden="true" />
              Entrega em cidade que não está em nenhuma lista fica sem taxa e aparece no fechamento para o financeiro definir.</p>
          </div>}>
          {draft.groups.length === 0 && <p className="p-5 text-sm text-muted-foreground">Nenhuma cidade com taxa fixa.</p>}
          <div className="divide-y">{draft.groups.map((group, index) => {
            const editGroup = (patch: Partial<Draft['groups'][number]>) => update({ groups: draft.groups.map((item, key) => key === index ? { ...item, ...patch } : item) });
            return <div key={group.key} className="grid items-start gap-4 p-5 md:grid-cols-[150px_minmax(0,1fr)_auto]">
              <div className="space-y-1.5"><Label htmlFor={'group-reais-' + index} className="text-xs text-muted-foreground">Taxa por entrega</Label>
                <UnitInput id={'group-reais-' + index} label={`Taxa do grupo ${index + 1}`} value={group.reais} prefix="R$"
                  error={built.errors['group-reais-' + index]} onChange={value => editGroup({ reais: value })} />
                <FieldError text={built.errors['group-reais-' + index]} /></div>
              <div className="space-y-1.5"><Label htmlFor={'group-cities-' + index} className="text-xs text-muted-foreground">Cidades ({group.cities.length})</Label>
                <CityPicker id={'group-cities-' + index} label={`Cidades do grupo ${index + 1}`} cities={group.cities} onChange={cities => editGroup({ cities })}
                  placeOf={placeOf} disabled={busy} invalid={!!built.errors['group-cities-' + index]} />
                <FieldError text={built.errors['group-cities-' + index]} /></div>
              <Button type="button" variant="ghost" size="icon" className="md:mt-6" aria-label={`Tirar grupo ${index + 1}`}
                onClick={() => update({ groups: draft.groups.filter((_, key) => key !== index) })}><Trash2 className="size-4" aria-hidden="true" /></Button>
            </div>;
          })}</div>
        </Section>

        <Section icon={<Wallet className="size-4" aria-hidden="true" />} title="Ajuda de custo e bônus" description="Somados às taxas no saldo da semana.">
          <div className="grid gap-5 p-5 sm:grid-cols-2 lg:grid-cols-4">
            {([
              ['allowance', 'Ajuda de custo por dia', 'R$', undefined, 'Dia com ao menos uma entrega paga.'],
              ['bonus', 'Bônus da semana', 'R$', undefined, 'Pago quando a meta é atingida.'],
              ['target', 'Meta de entregas', undefined, '%', 'Realizadas no total da semana.'],
              ['baseDays', 'Dias para o bônus cheio', undefined, 'dias', built.rule ? bonusPerDayText(built.rule) + '.' : 'Com menos dias, o bônus é proporcional.'],
            ] as const).map(([key, label, prefix, suffix, hint]) => <div key={key} className="space-y-1.5">
              <Label htmlFor={'rule-' + key}>{label}</Label>
              <UnitInput id={'rule-' + key} label={label} value={draft[key]} prefix={prefix} suffix={suffix} error={built.errors[key]}
                onChange={value => update({ [key]: value } as Partial<Draft>)} />
              {built.errors[key] ? <FieldError text={built.errors[key]} /> : <p className="text-xs text-muted-foreground">{hint}</p>}
            </div>)}
          </div>
        </Section>
      </div>

      <div className="flex flex-col gap-6 xl:sticky xl:top-24">
        <section className="space-y-3 rounded-lg border bg-card p-5 shadow-sm">
          <h3 className="flex items-center gap-2 font-semibold"><CalendarRange className="size-4 text-muted-foreground" aria-hidden="true" />Vale a partir de</h3>
          <div className="rounded-md border">
            <WeekPicker week={effectiveWeek || minWeek} minWeek={minWeek} disabled={busy} align="start" className="w-full justify-start rounded-md"
              onChange={week => setEffectiveWeek(week < minWeek ? minWeek : week)} />
          </div>
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            <li className="flex gap-2"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />Semanas já fechadas não mudam.
              {state.lastClosedWeek ? ` A última com entregador fechado é a de ${weeklyDayLabel(state.lastClosedWeek)}.` : ''}</li>
            <li className="flex gap-2"><RefreshCw className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />Semanas abertas a partir desta são recalculadas. Pedido já conferido cuja taxa mudar volta para “A conferir”.</li>
          </ul>
          {startsInPast && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            A semana escolhida já passou e ainda está aberta: o valor de quem trabalhou nela muda. Prévia salva precisa ser salva de novo.</p>}
        </section>

        <section className="space-y-3 rounded-lg border bg-card p-5 shadow-sm">
          <h3 className="flex items-center gap-2 font-semibold"><Calculator className="size-4 text-muted-foreground" aria-hidden="true" />Simular uma entrega</h3>
          <div className="grid grid-cols-[minmax(0,1fr)_104px] gap-2">
            <div className="space-y-1"><Label htmlFor="sim-city" className="text-xs text-muted-foreground">Cidade</Label>
              <select id="sim-city" value={allCities.some(city => city.code === simCity) || simCity === 'outside' ? simCity : allCities[0]?.code ?? 'outside'}
                onChange={event => setSimCity(event.target.value)} className="h-10 w-full rounded-md border bg-background px-2 text-sm">
                {allCities.map(city => <option key={city.code} value={city.code}>{city.name}</option>)}
                <option value="outside">Cidade fora da tabela</option>
              </select></div>
            <div className="space-y-1"><Label htmlFor="sim-km" className="text-xs text-muted-foreground">Distância</Label>
              <UnitInput id="sim-km" label="Distância da simulação" value={simKm} suffix="km" onChange={setSimKm} /></div>
          </div>
          <div className="rounded-md bg-muted px-3 py-2.5" aria-live="polite">
            <p className={cn('text-2xl font-bold tabular-nums', simulated.cents === null ? 'text-muted-foreground' : 'text-primary')}>
              {simulated.cents === null ? 'Sem taxa' : displayCents(simulated.cents)}</p>
            <p className="text-xs text-muted-foreground">{simWhy}{!built.rule && dirty ? ' (com a última versão, até o rascunho ficar certo)' : ''}</p>
          </div>
        </section>

        <section className="space-y-3 rounded-lg border bg-card p-5 shadow-sm">
          <h3 className="flex items-center gap-2 font-semibold"><GitCompare className="size-4 text-muted-foreground" aria-hidden="true" />
            {latest ? `Mudanças em relação à versão ${latest.version}` : 'Mudanças em relação aos valores iniciais'}</h3>
          {!built.rule && dirty ? <p className="text-sm text-destructive">Corrija os campos marcados para ver as mudanças.</p>
            : changes.length ? <ul className="space-y-1.5 text-sm">{changes.map(change => <li key={change} className="flex gap-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />{change}</li>)}</ul>
              : <p className="text-sm text-muted-foreground">Nenhuma mudança ainda.</p>}
        </section>
      </div>
    </div>

    <VersionsDialog open={history} onOpenChange={setHistory} state={state}
      onUse={version => { if (version.definition) { setDraft(draftFrom(version.definition)); setHistory(false); setNotice(''); } }} />
    <AlertDialog open={confirming} onOpenChange={open => { if (!busy) setConfirming(open); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Publicar a versão {nextVersion}?</AlertDialogTitle>
          <AlertDialogDescription>
            Vale a partir da semana de {effectiveWeek ? weekLabel(effectiveWeek) : ''}. Semanas já fechadas não mudam; semanas abertas a partir desta
            são recalculadas, e pedido conferido cuja taxa mudar volta para “A conferir”.
            {startsInPast ? ' Isso inclui semana que já passou: o valor de quem trabalhou nela muda.' : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5 text-sm">{changes.map(change => <li key={change}>{change}</li>)}</ul>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Voltar</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={event => { event.preventDefault(); void publish(); }}>{busy ? 'Publicando…' : 'Publicar versão ' + nextVersion}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

