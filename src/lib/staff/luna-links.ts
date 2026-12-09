export function lunaAppUrl(
  path:`/${string}`,
  env:Record<string,string|undefined>={NEXT_PUBLIC_LUNA_APP_URL:process.env.NEXT_PUBLIC_LUNA_APP_URL},
):string|null {
  const raw=env.NEXT_PUBLIC_LUNA_APP_URL?.trim();
  if (!raw) return null;
  let url:URL;
  try {url=new URL(raw);} catch {return null;}
  if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash ||
      (url.pathname!=='/' && url.pathname!=='')) return null;
  return `${url.origin}${path}`;
}
