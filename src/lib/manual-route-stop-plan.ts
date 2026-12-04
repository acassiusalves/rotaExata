import { ZodError } from 'zod';
import { EarningsRequestError } from './earnings/session-request.ts';
import type { PlaceValue } from './types.ts';
import type { ExistingRoutePlan, RouteMetrics } from './route-stop-mutations.ts';
import { RouteStructureConflictError, validateStopIdentities } from './route-stop-reconciliation.ts';
import { getStopIdentityKey } from './route-stop-utils.ts';
import { staffRouteMetricsSchema } from './staff/route-plan-contract.ts';

export type ManualStopAttempt = {
  key: string;
  stop: PlaceValue;
  plan: ExistingRoutePlan & { metrics: RouteMetrics };
};

export function verifyManualAdditionDraft(base: PlaceValue[], pending?: PlaceValue[] | null) {
  if (!pending) return;
  const baseKeys = validateStopIdentities(base, 'A rota');
  const pendingKeys = new Set(validateStopIdentities(pending, 'O rascunho'));
  if (pendingKeys.size !== baseKeys.length || baseKeys.some(key => !pendingKeys.has(key))) {
    throw new RouteStructureConflictError('Aplique ou desfaça as transferências pendentes antes de adicionar a parada.');
  }
}

export function metricsForManualAddition(status: string | undefined, result: RouteMetrics | null) {
  const checked = staffRouteMetricsSchema.safeParse(result && {
    encodedPolyline: result.encodedPolyline,
    distanceMeters: result.distanceMeters,
    duration: result.duration,
  });
  if (checked.success && checked.data.encodedPolyline.trim()) return checked.data;
  if (status === 'dispatched' || status === 'in_progress') return null;
  return { encodedPolyline: '', distanceMeters: 0, duration: '0s' };
}

export function draftWithManualAddition(
  base: PlaceValue[],
  latest: PlaceValue[],
  pending: PlaceValue[],
  added: PlaceValue,
) {
  const addedKey = getStopIdentityKey(added);
  const current = new Map(latest.map(stop => [getStopIdentityKey(stop), stop]));
  if (latest.length !== base.length + 1 || current.size !== latest.length ||
      !current.has(addedKey) || base.some(stop => !current.has(getStopIdentityKey(stop)))) {
    throw new RouteStructureConflictError();
  }
  if (pending.some(stop => getStopIdentityKey(stop) === addedKey)) {
    verifyManualAdditionDraft(latest, pending);
    return pending;
  }
  verifyManualAdditionDraft(base, pending);
  return [...pending.map(stop => ({ ...stop, ...current.get(getStopIdentityKey(stop)) })), current.get(addedKey)!];
}

export function manualAdditionRejected(error: unknown) {
  return error instanceof RouteStructureConflictError || error instanceof ZodError ||
    error instanceof EarningsRequestError && error.status >= 400 && error.status < 500 &&
    ![408, 429].includes(error.status);
}
