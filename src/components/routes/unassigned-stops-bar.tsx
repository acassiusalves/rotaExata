'use client';

import { useEffect, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { AlertCircle, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isValidOrigin } from '@/lib/default-origin';
import type { StaffPlanningStop } from '@/lib/staff/editor-contract';
import type { PlaceValue } from '@/lib/types';
import { cn } from '@/lib/utils';

type PlanningDetails = {
  entry: StaffPlanningStop;
  destination: string;
  onEdit: (entry: StaffPlanningStop) => void;
};

function UnassignedStopCircle({ stop, index, onOpenInfo, planning }: {
  stop: PlaceValue;
  index: number;
  onOpenInfo: (stopId: string) => void;
  planning?: PlanningDetails;
}) {
  const [open, setOpen] = useState(false);
  const routable = isValidOrigin(stop);
  const name = stop.customerName || stop.address?.split(',')[0] || 'Ponto';
  const order = stop.orderNumber || planning?.entry.orderId;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: planning ? 'planning-'+planning.entry.stopId : 'unassigned-'+(stop.id ?? stop.placeId ?? index),
    data: planning
      ? { routeKey: 'planning', planningStopId: planning.entry.stopId, stop, index }
      : { routeKey: 'unassigned', index, stop },
    disabled: !routable,
  });

  useEffect(() => {
    if (isDragging) setOpen(false);
  }, [isDragging]);

  const circle = (
    <button
      ref={setNodeRef}
      type="button"
      style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined }}
      {...(routable ? attributes : {})}
      {...(routable ? listeners : {})}
      disabled={!routable && !planning}
      aria-label={planning ? (routable ? 'Arrastar pedido ' : 'Ver endereço do pedido ')+order : undefined}
      title={routable
        ? (planning ? order+' · '+name : name)+' - Arraste para uma rota'
        : (planning ? order+' · '+name+' - ' : '')+'Sem coordenadas válidas'}
      onClick={planning ? undefined : () => onOpenInfo(String(stop.id))}
      className={cn(
        'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold focus-visible:outline focus-visible:outline-ring',
        routable
          ? 'touch-none cursor-grab bg-black text-white hover:bg-slate-800 active:cursor-grabbing dark:bg-white dark:text-black dark:hover:bg-slate-200'
          : 'bg-amber-500 text-white disabled:cursor-not-allowed disabled:opacity-70',
        isDragging && 'opacity-50',
      )}
    >
      {index + 1}
      {!routable && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-white bg-red-500" />}
    </button>
  );
  if (!planning) return circle;

  const warning = stop.validationIssues?.join(' · ') ||
    (!routable ? 'Endereço sem coordenadas' : stop.addressSeverity || stop.hasValidationIssues ? 'Confira o endereço' : '');

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{circle}</PopoverTrigger>
      <PopoverContent align="start" aria-label={'Pedido '+order} className="space-y-2 text-sm">
        <p className="font-medium">{order} · {stop.customerName || 'Pedido Lunna'}</p>
        <p className="break-words text-muted-foreground">{stop.address || stop.addressString || 'Endereço não informado'}</p>
        <p className="text-xs text-muted-foreground">Rota indicada no Lunna {planning.destination}</p>
        {warning && <p className="flex items-start gap-1 text-xs text-amber-700 dark:text-amber-300">
          <AlertCircle className="h-4 w-4 shrink-0" /> {warning}
        </p>}
        <Button type="button" size="sm" variant="outline"
          aria-label={'Editar endereço do pedido '+order} onClick={() => {
            setOpen(false);
            planning.onEdit(planning.entry);
          }}>
          <Pencil className="mr-1 h-3 w-3" /> Editar endereço
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function UnassignedStopsBar({ stops, entries, loadError, staleOrders, destination, onOpenInfo, onEdit }: {
  stops: PlaceValue[];
  entries: StaffPlanningStop[];
  loadError: boolean;
  staleOrders: string[];
  destination: (routeId: string) => string;
  onOpenInfo: (stopId: string) => void;
  onEdit: (entry: StaffPlanningStop) => void;
}) {
  const hasStops = stops.length > 0 || entries.length > 0;
  if (!hasStops && !loadError && !staleOrders.length) return null;

  return (
    <div className="min-w-0 space-y-1 border-l border-border pl-4">
      {hasStops && <div role="group" aria-label="Não alocados" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Não alocados</span>
        {stops.map((stop, index) => (
          <UnassignedStopCircle key={'unassigned-'+(stop.id ?? stop.placeId ?? index)}
            stop={stop} index={index} onOpenInfo={onOpenInfo} />
        ))}
        {entries.map((entry, index) => (
          <UnassignedStopCircle key={'planning-'+entry.stopId}
            stop={entry.stop} index={stops.length+index} onOpenInfo={onOpenInfo}
            planning={{ entry, destination: destination(entry.requestedRouteId), onEdit }} />
        ))}
      </div>}
      {loadError && <p role="status" className="text-xs text-muted-foreground">Falha ao atualizar os pedidos do Lunna. Tentando novamente.</p>}
      {staleOrders.length > 0 && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
        A pendência mudou durante a edição. Confira {staleOrders.length === 1 ? 'o pedido' : 'os pedidos'} {staleOrders.join(', ')}.
      </p>}
    </div>
  );
}
