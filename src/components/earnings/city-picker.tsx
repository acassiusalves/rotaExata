'use client';
// Escolha de municípios pela lista oficial do IBGE (servicodados.ibge.gov.br, pública e sem chave), em vez de texto livre.
// A lista de cada estado é baixada uma vez por visita. Cidade que já está em outro lugar da regra aparece apagada, com o motivo.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Loader2, MapPin, Search, X } from 'lucide-react';
import { BRAZIL_UFS, parseIbgeCities, searchCities } from '@/lib/earnings/ibge-cities';
import type { WeeklyCity } from '@/lib/earnings/weekly-rule';
import { cn } from '@/lib/utils';

const ufName = (uf: string) => BRAZIL_UFS.find(([code]) => code === uf)?.[1] ?? uf;


const cache = new Map<string, Promise<WeeklyCity[]>>();
function loadCities(uf: string) {
  let pending = cache.get(uf);
  if (!pending) {
    pending = fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios?view=nivelado`)
      .then(response => { if (!response.ok) throw new Error('ibge_unavailable'); return response.json(); })
      .then(rows => parseIbgeCities(rows, uf));
    pending.catch(() => cache.delete(uf));
    cache.set(uf, pending);
  }
  return pending;
}


export function CityPicker({ id, label, cities, onChange, placeOf, disabled, invalid }: {
  id: string;
  label: string;
  cities: WeeklyCity[];
  onChange: (cities: WeeklyCity[]) => void;
  // Onde a cidade já está na regra (fora desta lista), para não deixar escolher de novo. Null: livre.
  placeOf: (city: WeeklyCity) => string | null;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [uf, setUf] = useState('GO');
  const [state, setState] = useState<{ uf: string; status: 'loading' | 'ready' | 'error'; cities: WeeklyCity[] }>({ uf: 'GO', status: 'loading', cities: [] });
  const [active, setActive] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let canceled = false;
    setState(previous => previous.uf === uf && previous.status === 'ready' ? previous : { uf, status: 'loading', cities: [] });
    loadCities(uf)
      .then(list => { if (!canceled) setState({ uf, status: 'ready', cities: list }); })
      .catch(() => { if (!canceled) setState({ uf, status: 'error', cities: [] }); });
    return () => { canceled = true; };
  }, [open, uf, attempt]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const hits = useMemo(() => searchCities(state.cities, query), [state.cities, query]);
  const options = useMemo(() => hits.map(city => {
    const here = cities.some(item => item.code === city.code);
    const elsewhere = here ? null : placeOf(city);
    return { city, here, reason: here ? 'já está aqui' : elsewhere };
  }), [hits, cities, placeOf]);
  useEffect(() => { setActive(0); }, [query, uf]);

  const add = useCallback((city: WeeklyCity) => {
    onChange([...cities, city]);
    setQuery('');
    input.current?.focus();
  }, [cities, onChange]);

  function onKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(index => Math.min(index + 1, Math.max(options.length - 1, 0))); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)); }
    else if (event.key === 'Enter') {
      event.preventDefault();
      const option = options[active];
      if (option && !option.reason) add(option.city);
    } else if (event.key === 'Escape') setOpen(false);
    else if (event.key === 'Backspace' && !query && cities.length) onChange(cities.slice(0, -1));
  }

  return <div ref={box} className="relative">
    <div className={cn('flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border bg-background p-1.5', invalid && 'border-destructive',
      open && 'ring-2 ring-ring ring-offset-1', disabled && 'opacity-60')} onClick={() => !disabled && input.current?.focus()}>
      {cities.map(city => <span key={city.code} className="inline-flex h-7 items-center gap-1 rounded-md bg-muted pl-2 pr-1 text-sm">
        {city.name}<span className="text-xs text-muted-foreground">{city.uf}</span>
        {!disabled && <button type="button" aria-label={'Tirar ' + city.name} className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
          onClick={event => { event.stopPropagation(); onChange(cities.filter(item => item.code !== city.code)); }}><X className="size-3.5" aria-hidden="true" /></button>}
      </span>)}
      <div className="flex min-w-[10rem] flex-1 items-center gap-1.5 px-1">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input ref={input} id={id} type="text" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? listId + '-' + options[active].city.code : undefined}
          value={query} disabled={disabled} placeholder="Adicionar cidade" autoComplete="off"
          className="h-7 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setOpen(true); }} onKeyDown={onKey} />
      </div>
    </div>
    {open && !disabled && <div className="absolute left-0 top-full z-30 mt-1 w-full min-w-[20rem] max-w-md rounded-md border bg-popover p-1 text-popover-foreground shadow-lg">
      <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-muted-foreground">
        <span>Municípios de {ufName(uf)}, lista do IBGE</span>
        <label className="flex items-center gap-1">Estado
          <select value={uf} onChange={event => setUf(event.target.value)} aria-label="Estado da busca"
            className="rounded border bg-background px-1 py-0.5 text-xs text-foreground">
            {BRAZIL_UFS.map(([code]) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
      </div>
      <ul id={listId} role="listbox" aria-label={label} className="max-h-72 overflow-y-auto">
        {state.status === 'loading' && <li className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Carregando municípios…</li>}
        {state.status === 'error' && <li className="space-y-1 px-2 py-3 text-sm">
          <p className="text-destructive">Não foi possível carregar a lista do IBGE.</p>
          <button type="button" className="text-sm font-medium text-primary" onClick={() => setAttempt(value => value + 1)}>Tentar de novo</button>
        </li>}
        {state.status === 'ready' && !query.trim() && <li className="px-2 py-3 text-sm text-muted-foreground">Digite o nome da cidade.</li>}
        {state.status === 'ready' && query.trim() && !options.length && <li className="px-2 py-3 text-sm text-muted-foreground">Nenhum município de {ufName(uf)} com esse nome.</li>}
        {state.status === 'ready' && options.map((option, index) => <li key={option.city.code} id={listId + '-' + option.city.code} role="option"
          aria-selected={index === active} aria-disabled={!!option.reason}
          className={cn('flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm', index === active && !option.reason && 'bg-muted',
            option.reason && 'cursor-not-allowed text-muted-foreground')}
          onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()}
          onClick={() => { if (!option.reason) add(option.city); }}>
          {option.here ? <Check className="size-3.5" aria-hidden="true" /> : <MapPin className="size-3.5" aria-hidden="true" />}
          <span>{option.city.name}</span>
          <span className="ml-auto text-xs">{option.reason ?? option.city.uf}</span>
        </li>)}
      </ul>
    </div>}
  </div>;
}
