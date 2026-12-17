'use client';

import { useDraggable } from '@dnd-kit/core';
import { AlertCircle, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isValidOrigin } from '@/lib/default-origin';
import type { StaffPlanningStop } from '@/lib/staff/editor-contract';

function PlanningStopRow({entry,destination,onEdit}:{entry:StaffPlanningStop;destination:string;onEdit:()=>void}) {
  const {stop,stopId} = entry;
  const routable = isValidOrigin(stop);
  const {attributes,listeners,setNodeRef,isDragging} = useDraggable({
    id:'planning-'+stopId,data:{routeKey:'planning',planningStopId:stopId,stop},disabled:!routable,
  });
  const issues = stop.validationIssues ?? [];
  const warnings = issues.length ? issues.join(' · ')
    : !routable ? 'Endereço sem coordenadas'
    : stop.addressSeverity || stop.hasValidationIssues ? 'Confira o endereço' : '';

  return (
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2">
      <div className="min-w-0 flex-1">
        <button
          ref={setNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={'Arrastar pedido '+stop.orderNumber}
          disabled={!routable}
          className={'block max-w-full touch-none truncate rounded text-left text-sm font-medium focus-visible:outline focus-visible:outline-ring '+
            (routable ? 'cursor-grab active:cursor-grabbing' : 'cursor-not-allowed')+(isDragging ? ' opacity-50' : '')}
        >
          {stop.orderNumber} · {stop.customerName || 'Pedido Lunna'}
        </button>
        <p className="break-words text-sm text-muted-foreground">{stop.address || stop.addressString || 'Endereço não informado'}</p>
        <p className="text-xs text-muted-foreground">{destination}</p>
        {warnings && <p className="mt-1 flex items-start gap-1 text-xs text-amber-700 dark:text-amber-300">
          <AlertCircle className="h-4 w-4 shrink-0" /> {warnings}
        </p>}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onEdit}
        aria-label={'Editar endereço do pedido '+stop.orderNumber}>
        <Pencil className="mr-1 h-3 w-3" /> Editar endereço
      </Button>
    </li>
  );
}

export function LunnaPlanningStops({entries,loadError,staleOrders,destination,onEdit}:{
  entries:StaffPlanningStop[];loadError:boolean;staleOrders:string[];
  destination:(routeId:string)=>string;onEdit:(entry:StaffPlanningStop)=>void;
}) {
  if (!entries.length && !loadError && !staleOrders.length) return null;
  return (
    <section role="group" aria-label="Não alocados" className="space-y-2 border-b px-4 py-3">
      <h3 className="text-sm font-medium">Não alocados</h3>
      {loadError && <p role="status" className="text-sm text-muted-foreground">Falha ao atualizar os pedidos do Lunna. Tentando novamente.</p>}
      {staleOrders.length > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
        A pendência mudou durante a edição. Confira {staleOrders.length === 1 ? 'o pedido' : 'os pedidos'} {staleOrders.join(', ')}.
      </p>}
      <ul className="grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2">
        {entries.map(entry => <PlanningStopRow key={entry.stopId} entry={entry}
          destination={destination(entry.requestedRouteId)} onEdit={() => onEdit(entry)} />)}
      </ul>
    </section>
  );
}
