import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { StaffEditorRead } from '../../staff/editor-contract';
import { EarningsError } from '../earnings/transport';
import type { StaffActor } from './actor';

const nonceLength = 12;
const tagLength = 16;

export function planningCursor(actor: Pick<StaffActor,'userId'|'scopeId'>, read: Extract<StaffEditorRead,{kind:'planning-stops'}>) {
  const secret = process.env.SUPABASE_EARNINGS_SECRET_KEY;
  if (!secret) throw new EarningsError(503,'staff_unavailable');
  const key = createHmac('sha256',secret).update('rota-exata/planning-cursor/v1').digest();
  const scope = Buffer.from(JSON.stringify([actor.scopeId,actor.userId,read.scope,read.id]));

  return {
    seal(cursor: string | null) {
      if (!cursor) return null;
      // A page may end on a queue entry whose route this operator cannot read.
      const nonce = randomBytes(nonceLength);
      const cipher = createCipheriv('aes-256-gcm',key,nonce,{authTagLength:tagLength});
      cipher.setAAD(scope);
      const encrypted = cipher.update(Buffer.from(cursor,'base64url'));
      return Buffer.concat([nonce,encrypted,cipher.final(),cipher.getAuthTag()]).toString('base64url');
    },
    open(cursor?: string) {
      if (!cursor) return undefined;
      try {
        const data = Buffer.from(cursor,'base64url');
        if (data.length <= nonceLength+tagLength) throw new Error('Cursor incompleto');
        const decipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,nonceLength),{authTagLength:tagLength});
        decipher.setAAD(scope);
        decipher.setAuthTag(data.subarray(-tagLength));
        return Buffer.concat([decipher.update(data.subarray(nonceLength,-tagLength)),decipher.final()]).toString('base64url');
      } catch {
        throw new EarningsError(422,'staff_invalid_cursor');
      }
    },
  };
}
