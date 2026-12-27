function normalizeOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

export function campaignDeepLink(origin: string, campaignId: string): string {
  return `${normalizeOrigin(origin)}/campaigns/${encodeURIComponent(campaignId)}`;
}

export function sceneDeepLink(origin: string, sceneKey: string): string | null {
  const slash = sceneKey.indexOf("/");
  if (slash <= 0 || slash === sceneKey.length - 1) return null;
  const campaignId = sceneKey.slice(0, slash);
  const sceneId = sceneKey.slice(slash + 1);
  return `${normalizeOrigin(origin)}/campaigns/${encodeURIComponent(campaignId)}/scenes/${encodeURIComponent(sceneId)}`;
}
