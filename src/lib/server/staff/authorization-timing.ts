type AuthorizationStage='session'|'source-context'|'source-firestore'|'source-projection'|'directory'|'permissions';

export type StaffAuthorizationTimings=Partial<Record<AuthorizationStage,number>>;

export async function measureStaffAuthorization<T>(
  timings:StaffAuthorizationTimings|undefined,stage:AuthorizationStage,operation:()=>Promise<T>,
):Promise<T> {
  if (!timings) return operation();
  const started=performance.now();
  try {
    return await operation();
  } finally {
    timings[stage]=(timings[stage] ?? 0)+Math.round(performance.now()-started);
  }
}
