import { CampaignRoute } from "@/features/campaigns/campaign-routes";

export default async function CampaignPage({
  params,
  searchParams,
}: PageProps<"/campaigns/[campaignId]">) {
  const [{ campaignId }, query] = await Promise.all([params, searchParams]);
  return <CampaignRoute campaignId={campaignId} justCreated={query.created === "1"} />;
}
