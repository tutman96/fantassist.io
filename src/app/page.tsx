import { CampaignObservatory } from "@/features/campaigns/campaign-observatory";
import { CloudSyncProvider } from "@/features/cloud/cloud-context";
import { EditorSceneProvider } from "@/features/scenes/editor-scene-context";
import { TableSessionProvider } from "@/features/table/table-session-context";

export default function Home() {
  return (
    <TableSessionProvider>
      <EditorSceneProvider>
        <CloudSyncProvider>
          <CampaignObservatory landing />
        </CloudSyncProvider>
      </EditorSceneProvider>
    </TableSessionProvider>
  );
}
