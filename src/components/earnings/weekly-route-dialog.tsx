'use client';
// Diálogo "Ver no mapa": o trajeto da loja até a parada, com as rotas que o Google sugere, para conferir o km da taxa.
import { useEffect, useRef, useState } from 'react';
import { Loader } from '@googlemaps/js-api-loader';
import { ExternalLink } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { displayCents } from '@/lib/driver-statement';
import { stopFee, WEEKLY_POLICY_V1, type WeeklyPolicy } from '@/lib/earnings/weekly';
import type { WeeklyRouteTrace } from '@/lib/earnings/weekly-contract';

function km(meters: number) {
  return (meters / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' km';
}
function minutes(seconds: number | null) {
  return seconds === null ? null : Math.max(1, Math.round(seconds / 60)) + ' min';
}

// Abre o mesmo trajeto no Google Maps: origem na loja, destino no ponto usado, no modo da medição.
export function googleMapsDirectionsUrl(trace: Pick<WeeklyRouteTrace, 'destination' | 'address' | 'travelMode'>) {
  const destination = trace.destination ? trace.destination.lat + ',' + trace.destination.lng : trace.address ?? '';
  return 'https://www.google.com/maps/dir/?' + new URLSearchParams({
    api: '1', origin: WEEKLY_POLICY_V1.originAddress, destination, travelmode: trace.travelMode === 'DRIVE' ? 'driving' : 'two-wheeler',
  }).toString();
}

const failureText: Record<string, string> = {
  geocode_not_found: 'O Google não encontrou este endereço.',
  route_not_found: 'O Google não achou um trajeto até este ponto.',
  address_incomplete: 'A parada não tem ponto no mapa nem endereço completo para buscar.',
};

function TraceMap({ trace, highlight }: { trace: WeeklyRouteTrace; highlight: number | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let canceled = false;
    const drawn: { setMap: (map: google.maps.Map | null) => void }[] = [];
    const destination = trace.destination;
    if (!destination) return;
    // Mesmas opções do RouteMap: o carregador do Google recusa ser criado com opções diferentes na mesma página.
    new Loader({ apiKey: process.env.NEXT_PUBLIC_GMAPS_KEY!, libraries: ['places', 'geometry', 'geocoding', 'marker'], language: 'pt-BR', region: 'BR' })
      .load().then(() => {
        if (canceled || !ref.current) return;
        const map = new google.maps.Map(ref.current, { center: destination, zoom: 12, disableDefaultUI: true, zoomControl: true, clickableIcons: false });
        const bounds = new google.maps.LatLngBounds();
        bounds.extend(destination);
        trace.routes.forEach((route, index) => {
          if (!route.encodedPolyline) return;
          const path = google.maps.geometry.encoding.decodePath(route.encodedPolyline);
          path.forEach(point => bounds.extend(point));
          const main = index === highlight;
          drawn.push(new google.maps.Polyline({
            map, path, zIndex: main ? 2 : 1, strokeColor: main ? '#2563eb' : '#94a3b8', strokeOpacity: main ? 0.95 : 0.75, strokeWeight: main ? 6 : 4,
          }));
          if (main && path.length) drawn.push(new google.maps.Marker({ map, position: path[0], label: 'L', title: 'Loja' }));
        });
        drawn.push(new google.maps.Marker({ map, position: destination, label: 'C', title: 'Cliente' }));
        map.fitBounds(bounds, 32);
      })
      .catch(() => { if (!canceled) setProblem('O mapa não carregou. As distâncias continuam na lista abaixo.'); });
    return () => { canceled = true; drawn.forEach(item => item.setMap(null)); };
  }, [trace, highlight]);
  if (!trace.destination) return null;
  return <div className="space-y-1">
    <div ref={ref} role="img" aria-label="Mapa do trajeto da loja até o cliente" className="h-72 w-full rounded-lg border bg-muted" />
    {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
  </div>;
}

export function WeeklyRouteDialog({ open, onOpenChange, requestKey, title, load, formatError, policy = WEEKLY_POLICY_V1 }: {
  open: boolean;
  // Regra da semana: a taxa mostrada no diálogo sai dela.
  policy?: WeeklyPolicy;
  onOpenChange: (open: boolean) => void;
  // Muda a cada parada aberta: o diálogo busca o trajeto de novo.
  requestKey: string;
  title: string;
  load: () => Promise<WeeklyRouteTrace>;
  formatError: (error: unknown) => string;
}) {
  const [trace, setTrace] = useState<WeeklyRouteTrace | null>(null);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState<number | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!open) return;
    let canceled = false;
    setTrace(null); setError(''); setHighlight(null);
    loadRef.current()
      .then(result => { if (!canceled) { setTrace(result); setHighlight(result.shortestIndex); } })
      .catch(reason => { if (!canceled) setError(formatError(reason)); });
    return () => { canceled = true; };
  }, [open, requestKey, formatError]);

  const used = trace && trace.shortestIndex !== null ? trace.routes[trace.shortestIndex] : null;
  const fee = used && trace ? stopFee({ city: trace.city, distanceMeters: used.distanceMeters }, policy) : null;
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{trace?.address ?? 'Trajeto de moto da loja até o cliente.'}</DialogDescription>
      </DialogHeader>
      {!trace && !error && <p role="status" className="text-sm text-muted-foreground">Buscando o trajeto no Google Maps…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {trace && <div className="space-y-3 text-sm">
        {trace.status === 'failed'
          ? <p role="alert" className="text-destructive">{failureText[trace.failure ?? ''] ?? 'Não foi possível traçar o trajeto.'}</p>
          : <>
            <TraceMap trace={trace} highlight={highlight} />
            <p className="text-xs text-muted-foreground">
              Destino: {trace.destinationSource === 'route_point' ? 'o ponto do cliente usado na rota' : 'o endereço buscado no Google'} ·
              trajeto {trace.travelMode === 'DRIVE' ? 'de carro (o Google não tem rota de moto até aqui)' : 'de moto'}
            </p>
            <ul className="space-y-1.5">{trace.routes.map((route, index) => <li key={index}>
              <button type="button" onClick={() => setHighlight(index)} aria-pressed={highlight === index}
                className={'flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-left ' + (highlight === index ? 'border-primary bg-primary/5' : '')}>
                <span className="font-medium">Opção {index + 1}</span>
                <span className="flex flex-wrap gap-1">
                  {index === 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">Sugerida pelo Google</span>}
                  {index === trace.shortestIndex && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] text-blue-800 dark:bg-blue-950 dark:text-blue-200">Mais curta · usada na taxa</span>}
                </span>
                <span className="font-mono tabular-nums">{km(route.distanceMeters)}{minutes(route.durationSeconds) ? ' · ' + minutes(route.durationSeconds) : ''}</span>
              </button>
            </li>)}</ul>
            {used && fee && <p>Taxa pela distância mais curta: <b className="font-mono">{fee.cents === null ? 'a confirmar' : displayCents(fee.cents)}</b></p>}
          </>}
        <p className="text-muted-foreground">
          {trace.measured?.distanceMeters != null
            ? 'Distância gravada no fechamento: ' + km(trace.measured.distanceMeters) + (trace.measured.status === 'manual' ? ' (digitada pelo financeiro)' : '')
            : 'Este endereço ainda não foi medido no fechamento: use "Medir" na semana.'}
        </p>
        {trace.status === 'traced' && <a href={googleMapsDirectionsUrl(trace)} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">
          Abrir no Google Maps <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>}
      </div>}
    </DialogContent>
  </Dialog>;
}
