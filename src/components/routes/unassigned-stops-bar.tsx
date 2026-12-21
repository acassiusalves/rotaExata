'use client';

import { useEffect, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { AlertCircle, PackagePlus, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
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

type UnassignedRow = { key: string; stop: PlaceValue; entry?: StaffPlanningStop };

// A numeração da tabela deve seguir a barra sem misturar a fila do Lunna com as paradas já salvas.
export function unassignedStopRows(stops: PlaceValue[], entries: StaffPlanningStop[]): UnassignedRow[] {
  return [
    ...stops.map((stop, index) => ({ key: 'unassigned-'+(stop.id ?? stop.placeId ?? index), stop })),
    ...entries.map(entry => ({ key: 'planning-'+entry.stopId, stop: entry.stop, entry })),
  ];
}

export function UnassignedStopsBar({ rows, loadError, staleOrders, destination, onOpenInfo, onEdit }: {
  rows: UnassignedRow[];
  loadError: boolean;
  staleOrders: string[];
  destination: (routeId: string) => string;
  onOpenInfo: (stopId: string) => void;
  onEdit: (entry: StaffPlanningStop) => void;
}) {
  const hasStops = rows.length > 0;
  if (!hasStops && !loadError && !staleOrders.length) return null;

  return (
    <div className="min-w-0 space-y-1 border-l border-border pl-4">
      {hasStops && <div role="group" aria-label="Não alocados" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Não alocados</span>
        {rows.map(({ key, stop, entry }, index) => (
          <UnassignedStopCircle key={key} stop={stop} index={index} onOpenInfo={onOpenInfo}
            planning={entry && { entry, destination: destination(entry.requestedRouteId), onEdit }} />
        ))}
      </div>}
      {loadError && <p role="status" className="text-xs text-muted-foreground">Falha ao atualizar os pedidos do Lunna. Tentando novamente.</p>}
      {staleOrders.length > 0 && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
        A pendência mudou durante a edição. Confira {staleOrders.length === 1 ? 'o pedido' : 'os pedidos'} {staleOrders.join(', ')}.
      </p>}
    </div>
  );
}

export function UnassignedStopsTable({ rows, onEdit }: {
  rows: UnassignedRow[];
  onEdit: (stopId: string, entry?: StaffPlanningStop) => void;
}) {
  if (!rows.length) return null;
  const issues = rows.filter(({ stop }) => !isValidOrigin(stop)).length;
  return (
    <div className="space-y-4 p-4 mt-4 border-t">
      <div className="flex items-center gap-2 p-4 bg-blue-50 dark:bg-blue-950/30 rounded-lg border border-blue-200 dark:border-blue-800">
        <PackagePlus className="h-5 w-5 text-blue-600 flex-shrink-0" />
        <div>
          <p className="font-medium text-blue-800 dark:text-blue-200">
            {rows.length === 1 ? '1 pedido não alocado' : rows.length+' pedidos não alocados'}
          </p>
          {issues < rows.length && <p className="text-sm text-blue-600 dark:text-blue-400">
            Arraste os pontos numerados da barra de Não alocados para a rota.
          </p>}
        </div>
      </div>
      {issues > 0 && <div className="flex items-center gap-2 p-4 bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-800">
        <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0" />
        <p className="text-sm text-amber-800 dark:text-amber-200">
          {issues === 1 ? '1 endereço precisa de correção.' : issues+' endereços precisam de correção.'} Edite os endereços sinalizados antes de arrastar os pontos.
        </p>
      </div>}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[50px]">#</TableHead>
            <TableHead>Cliente</TableHead>
            <TableHead>Endereço</TableHead>
            <TableHead>Pedido</TableHead>
            <TableHead className="w-[100px]">Ações</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ key, stop, entry }, index) => (
            <TableRow key={key}>
              <TableCell className="font-medium">{index + 1}</TableCell>
              <TableCell>{stop.customerName || 'N/A'}</TableCell>
              <TableCell className="max-w-[300px] truncate" title={stop.address || stop.addressString}>
                {!isValidOrigin(stop) && <AlertCircle className="inline h-4 w-4 mr-1 text-amber-600" aria-label="Corrigir endereço" />}
                {stop.address || stop.addressString || 'Endereço não informado'}
              </TableCell>
              <TableCell>{stop.orderNumber || entry?.orderId || 'N/A'}</TableCell>
              <TableCell>
                <Button variant="outline" size="sm"
                  onClick={() => onEdit(entry?.stopId ?? String(stop.id ?? stop.placeId), entry)}>
                  <Pencil className="h-3 w-3 mr-1" /> Editar
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
