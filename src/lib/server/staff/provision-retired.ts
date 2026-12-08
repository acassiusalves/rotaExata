import { EarningsError } from '../earnings/transport.ts';

// Staff accounts are now created in Luna; only pending reservations may be resumed.
export function assertProvisionCommandAllowed(command:{action:string}):void {
  if (command.action==='reserve') throw new EarningsError(410,'staff_provision_retired');
}
