'use client';

import { useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { routePlanConflictNotice } from '@/lib/route-plan-batch-conflict-handling';
import { findSingleStopByIdentity, RouteStructureConflictError } from '@/lib/route-stop-reconciliation';
import { getStopIdentityKey, hasStopWithSameIdentity, removeStopWithSameIdentity } from '@/lib/route-stop-utils';
import {
  resolveRoutePlanMetrics, type RouteMetrics, type RoutePlanBatchInput, type SavedRoutePlan, type SavedRoutePlanBatch,
} from '@/lib/route-stop-mutations';
import type { PlaceValue, RouteInfo } from '@/lib/types';

export type TransferSelection = { sourceRouteId: string; stop: PlaceValue };
type TransferRoute = { key: string; id: string; name: string; driverName?: string; data: RouteInfo; pending: boolean };
type Props = {
  selection: TransferSelection;
  routes: TransferRoute[];
  origin: PlaceValue;
  compute: (origin: PlaceValue, stops: PlaceValue[]) => Promise<RouteInfo | null>;
  save: (input: RoutePlanBatchInput) => Promise<SavedRoutePlanBatch>;
  apply: (key: string, route: SavedRoutePlan, metrics?: RouteMetrics) => void;
  notify: (route: SavedRoutePlan) => Promise<unknown>;
  onTransferred?: (source: TransferRoute, target: TransferRoute, stop: PlaceValue) => void;
  onClose: () => void;
};

export function RouteStopTransferDialog({ selection, routes, origin, compute, save, apply, notify, onTransferred, onClose }: Props) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { sourceRouteId, stop } = selection;
  const source = routes.find(route => route.id === sourceRouteId);
  const targets = routes.filter(route => route.id !== sourceRouteId);

  async function transfer(target: TransferRoute) {
    if (!source || saving || source.pending || target.pending) return;
    setSaving(target.id);
    setError('');
    try {
      const current = findSingleStopByIdentity(source.data.stops, stop);
      const stopKey = getStopIdentityKey(current);
      if (!stopKey || current.id !== stop.id) throw new RouteStructureConflictError();
      if (hasStopWithSameIdentity(target.data.stops, current)) {
        setError('A rota escolhida já contém esta parada.');
        return;
      }
      // Capture both bases before recalculation. A newer snapshot must not silently
      // replace the base against which these two lists were prepared.
      const pair = [source, target];
      const stops = [removeStopWithSameIdentity(source.data.stops, current), [...target.data.stops, current]];
      const existingPlans = await Promise.all(pair.map(async (route, index) => {
        const plannedStops = stops[index];
        const metrics = resolveRoutePlanMetrics(plannedStops, plannedStops.length ? await compute(origin, plannedStops) : null);
        return { routeId: route.id, baseStops: route.data.stops, plannedStops, metrics };
      }));
      if (existingPlans.some(plan => !plan.metrics)) {
        setError('Não foi possível recalcular o trajeto. Tente transferir novamente.');
        return;
      }
      const result = await save({ existingPlans, transferIntents: [{ sourceRouteId, targetRouteId: target.id, stopKey }] });
      result.existingRoutes.forEach((route, index) => {
        apply(pair[index].key, route, existingPlans[index].metrics);
        void notify(route).catch(reason => console.error('Erro ao notificar o motorista da transferência', reason));
      });
      onTransferred?.(source, target, current);
      toast({ title: 'Parada transferida', description: `A parada foi movida para ${target.name}.` });
      onClose();
    } catch (reason) {
      setError(reason instanceof RouteStructureConflictError
        ? routePlanConflictNotice(reason).description
        : 'Não foi possível confirmar a transferência. Confira as rotas antes de tentar novamente.');
    } finally {
      setSaving(null);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Transferir parada</DialogTitle>
          <DialogDescription>
            Escolha a rota de destino de {[stop.orderNumber, stop.customerName || stop.address].filter(Boolean).join(' · ')}.
            A transferência será salva ao escolher a rota.
          </DialogDescription>
        </DialogHeader>
        {!source ? <p role="alert">A rota de origem mudou. Recarregue as rotas para continuar.</p>
          : source.pending ? <p role="alert">Aplique ou cancele as edições pendentes antes de transferir.</p>
          : <div className="max-h-[45vh] space-y-2 overflow-y-auto">
            {targets.map(target => (
              <Button key={target.id} variant="outline" className="h-auto w-full justify-between gap-4 py-3 text-left"
                disabled={!!saving || target.pending} onClick={() => transfer(target)}>
                <span className="min-w-0 space-y-1">
                  <span className="block truncate font-semibold">{target.driverName || target.name}</span>
                  <span className="block truncate text-xs font-normal text-muted-foreground">
                    {[target.driverName && target.name, target.data.code !== target.name && target.data.code,
                      target.data.status === 'draft' && 'Rascunho', target.pending && 'Edições pendentes',
                      target.data.stops.length === 1 ? '1 parada' : `${target.data.stops.length} paradas`].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {saving === target.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              </Button>
            ))}
            {!targets.length && <p className="text-sm text-muted-foreground">Nenhuma outra rota disponível.</p>}
          </div>}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={!!saving} onClick={onClose}>Cancelar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
