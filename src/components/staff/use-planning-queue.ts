'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ZodError } from 'zod';
import { useToast } from '@/hooks/use-toast';
import { isValidOrigin } from '@/lib/default-origin';
import { EarningsRequestError } from '@/lib/earnings/session-request';
import { RoutePlanBlockedError } from '@/lib/route-plan-batch-conflict-handling';
import { RouteStructureConflictError } from '@/lib/route-stop-reconciliation';
import { findStopIndexByIdentity, getStopIdentityKey } from '@/lib/route-stop-utils';
import type { StaffPlanningAddress, StaffPlanningStop } from '@/lib/staff/editor-contract';
import type { PlanningAllocation } from '@/lib/staff/route-plan-contract';
import type { PlaceValue, RouteInfo } from '@/lib/types';
import type { useRouteEditor } from './use-route-editor';

type Editor = ReturnType<typeof useRouteEditor>;
type PlanInput = Parameters<Editor['plan']>[0];
type PendingEdits = Record<string, PlaceValue[] | null>;
type RouteDraft = { baseStops: PlaceValue[]; allocations: PlanningAllocation[] };
type Destination = {
  key: string;
  id: string;
  serviceId: string | null;
  route: RouteInfo;
  driverId?: string | null;
  baseStops: PlaceValue[];
};

export function usePlanningQueue(
  scope: 'route' | 'service', anchor: string | undefined,
  { watch, readPlanningStops, editPlanningStop, native }: Pick<Editor,'watch'|'readPlanningStops'|'editPlanningStop'|'native'>,
  pendingEdits: PendingEdits, setPendingEdits: Dispatch<SetStateAction<PendingEdits>>,
) {
  const { toast } = useToast();
  const [projection, setProjection] = useState<{anchor:string; entries:StaffPlanningStop[]}>();
  const [loadError, setLoadError] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, RouteDraft>>({});
  const unconfirmed = useRef<{key:string;input:PlanInput}>();
  const saving = useRef(false);
  const [savingAddress, setSavingAddress] = useState(false);
  const entries = projection?.anchor === anchor ? projection?.entries ?? [] : [];

  useEffect(() => {
    if (!native || !anchor) return;
    setLoadError(false);
    return watch({kind:'planning-stops',scope,id:anchor}, results => {
      setProjection({anchor,entries:results});
      setLoadError(false);
    }, () => setLoadError(true));
  }, [native, anchor, scope, watch]);

  const allocations = Object.values(drafts).flatMap(route => route.allocations);
  const stagedIds = new Set(allocations.map(allocation => allocation.stopId));
  const available = entries.filter(entry => !stagedIds.has(entry.stopId));
  const staleOrders = projection?.anchor === anchor && !loadError ? Object.entries(drafts).flatMap(([key,draft]) =>
    draft.allocations.flatMap(allocation => {
      const current = entries.find(entry => entry.stopId === allocation.stopId);
      if (current?.addressVersion === allocation.expectedAddress &&
          current.requestedRouteId === (allocation.requestedRouteId ?? allocation.targetRouteId)) return [];
      return [pendingEdits[key]?.find(stop => stop.id === allocation.stopId)?.orderNumber ?? allocation.orderId];
    })) : [];

  function blockMutation(routeKey: string) {
    if (!drafts[routeKey]) return false;
    toast({variant:'destructive',title:'Aplique ou cancele as edições pendentes antes de alterar esta rota.'});
    return true;
  }

  function stage(stopId: string, target: Destination | undefined, before: PlaceValue | undefined) {
    const entry = available.find(row => row.stopId === stopId);
    if (!entry) return;
    if (!target) {
      toast({variant:'destructive',title:'Solte o pedido na linha do tempo de uma rota.'});
      return;
    }
    if (target.serviceId !== entry.serviceId) {
      toast({variant:'destructive',title:entry.serviceId
        ? 'Escolha uma rota do mesmo serviço.' : 'Escolha uma rota avulsa.'});
      return;
    }
    const hasTransfer = Object.entries(pendingEdits).some(([key,stops])=>stops?.some(stop=>
      stop._movedFromRoute && (key === target.key || stop._movedFromRoute === target.key)));
    if (hasTransfer) {
      toast({variant:'destructive',title:'Aplique ou cancele a transferência pendente antes de incluir o pedido.'});
      return;
    }
    if (!target.driverId || !['dispatched','in_progress'].includes(target.route.status ?? '')) {
      toast({variant:'destructive',title:'Confira o motorista e a situação da rota antes de incluir o pedido.'});
      return;
    }
    if (!isValidOrigin(entry.stop)) {
      toast({variant:'destructive',title:'Corrija o endereço antes de incluir o pedido na rota.'});
      return;
    }
    if (before && (['en_route','arrived','completed','failed'].includes(before.deliveryStatus ?? '') ||
      before.wentToLocation || before.arrivedAt || before.completedAt)) {
      toast({variant:'destructive',title:'Coloque o pedido após as paradas com execução registrada.'});
      return;
    }

    const stops = pendingEdits[target.key] ?? target.route.stops;
    const index = before ? findStopIndexByIdentity(stops,before) : stops.length;
    if (index < 0 || stops.some(stop => getStopIdentityKey(stop) === getStopIdentityKey(entry.stop))) {
      toast({variant:'destructive',title:'Confira a posição e os pedidos que já estão na rota.'});
      return;
    }
    const existing = drafts[target.key];
    const next = [...stops];
    const staged = {...entry.stop,_wasMoved:true};
    next.splice(index,0,staged);
    setPendingEdits(previous=>({...previous,[target.key]:next}));
    setDrafts(previous=>({...previous,[target.key]:{
      baseStops:existing?.baseStops ?? [...target.baseStops],
      allocations:[...(existing?.allocations ?? []),{
        orderId:entry.orderId,stopId,targetRouteId:target.id,
        ...(entry.requestedRouteId !== target.id ? {requestedRouteId:entry.requestedRouteId} : {}),
        expectedDriverId:existing?.allocations[0].expectedDriverId ?? target.driverId,
        expectedAddress:entry.addressVersion,
      }],
    }}));
  }

  function clear(applied = false) {
    if (applied && anchor && projection?.anchor === anchor && stagedIds.size) {
      setProjection(previous => previous && ({...previous,entries:previous.entries.filter(entry => !stagedIds.has(entry.stopId))}));
    }
    setDrafts({});
    unconfirmed.current = undefined;
  }

  async function refresh() {
    if (!anchor) return;
    const latest = await readPlanningStops({kind:'planning-stops',scope,id:anchor}).catch(() => null);
    if (latest) setProjection(previous => previous?.anchor === anchor ? {anchor,entries:latest} : previous);
  }

  function discardChangedOrders(stopIds: Set<string>) {
    const affected = Object.entries(drafts).filter(([,draft]) =>
      draft.allocations.some(allocation => stopIds.has(allocation.stopId)));
    if (!affected.length) return;

    setDrafts(previous => {
      const next = {...previous};
      for (const [key] of affected) {
        const draft = next[key];
        if (!draft) continue;
        const remaining = draft.allocations.filter(allocation => !stopIds.has(allocation.stopId));
        if (remaining.length) next[key] = {...draft,allocations:remaining};
        else delete next[key];
      }
      return next;
    });
    setPendingEdits(previous => {
      const next = {...previous};
      for (const [key,{baseStops}] of affected) {
        const current = previous[key];
        if (!current) continue;
        const remaining = current.filter(stop => !stopIds.has(stop.id));
        const unchanged = remaining.length === baseStops.length && remaining.every((stop,index) =>
          getStopIdentityKey(stop) === getStopIdentityKey(baseStops[index]));
        next[key] = unchanged ? null : remaining;
      }
      return next;
    });
  }

  async function saveDraft(input: PlanInput, save: Editor['plan']) {
    if (!input.planningAllocations?.length) return {result:await save(input),input};

    const key = JSON.stringify({
      allocations:input.planningAllocations,
      edits:Object.entries(pendingEdits).map(([route,stops])=>[route,stops?.map(stop=>[stop.id,getStopIdentityKey(stop),stop._movedFromRoute])]),
    });
    const submitted = unconfirmed.current?.key === key ? unconfirmed.current.input : input;
    unconfirmed.current = {key,input:submitted};
    try {
      const result = await save(submitted);
      unconfirmed.current = undefined;
      return {result,input:submitted};
    } catch (error) {
      if (error instanceof ZodError) {
        unconfirmed.current = undefined;
        throw new RoutePlanBlockedError('Confira os dados e as posições dos pedidos antes de aplicar o rascunho.');
      }
      if (error instanceof RouteStructureConflictError ||
        error instanceof EarningsRequestError && error.status >= 400 && error.status < 500) {
        unconfirmed.current = undefined;
      }
      if (error instanceof EarningsRequestError && error.status === 409 && error.code === 'staff_planning_order_changed') {
        const reported = new Set(error.issues
          .filter(issue => issue.code === error.code).map(issue => issue.stopId));
        const affected = (submitted.planningAllocations ?? []).filter(allocation => reported.has(allocation.stopId));
        const numbers = affected.flatMap(({targetRouteId,stopId}) => {
          const order = submitted.existingPlans.find(plan => plan.routeId === targetRouteId)
            ?.plannedStops.find(stop => stop.id === stopId)?.orderNumber;
          return order ? [order] : [];
        });
        discardChangedOrders(new Set(affected.map(allocation => allocation.stopId)));
        await refresh();
        const changed = numbers.length > 1 ? 'Os dados dos pedidos ' + numbers.join(', ') + ' mudaram.'
          : numbers.length === 1 ? 'Os dados do pedido ' + numbers[0] + ' mudaram.' : 'Os dados do pedido mudaram.';
        const action = numbers.length > 1 ? 'Retire esses pedidos do planejamento no Lunna e envie-os novamente.'
          : 'Retire o pedido do planejamento no Lunna e envie-o novamente.';
        throw new RoutePlanBlockedError(changed + ' ' + action);
      }
      if (error instanceof RouteStructureConflictError) await refresh();
      throw error;
    }
  }

  async function saveAddress(entry: StaffPlanningStop, address: StaffPlanningAddress) {
    if (saving.current || !anchor) return false;
    saving.current = true;
    setSavingAddress(true);
    try {
      const saved = await editPlanningStop(entry,address);
      setProjection(previous => previous?.anchor === anchor ?
        {anchor,entries:previous.entries.map(item => item.stopId === saved.stopId ? saved : item)} : previous);
      toast({title:'Endereço atualizado'});
      return true;
    } catch (error) {
      toast({variant:'destructive',title:'Não foi possível salvar o endereço',
        description:error instanceof RoutePlanBlockedError ? error.message : 'Confira os dados do endereço e tente novamente.'});
      if (error instanceof RouteStructureConflictError) await refresh();
      return false;
    } finally {
      saving.current = false;
      setSavingAddress(false);
    }
  }

  return {available,loadError,drafts,allocations,staleOrders,stage,blockMutation,clear,
    saveAddress,savingAddress,saveDraft,hasUnconfirmedApply:()=>Boolean(unconfirmed.current)};
}
