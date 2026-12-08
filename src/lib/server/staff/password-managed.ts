import { EarningsError } from '../earnings/transport.ts';

// Luna-linked staff get the Luna password back on every sync run, so a password
// change required here would be undone; the server refuses it, not only the UI.
export function assertPasswordCommandAllowed(action:string,target:{sourceUid?:string}):void {
  if (action==='require_password_change' && target.sourceUid) throw new EarningsError(409,'staff_password_managed_by_luna');
}
