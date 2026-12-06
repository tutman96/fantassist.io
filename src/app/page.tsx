import { CampaignObservatory } from "@/features/campaigns/campaign-observatory";
import { EditorSceneProvider } from "@/features/scenes/editor-scene-context";
import { TableSessionProvider } from "@/features/table/table-session-context";

export default function Home() {
  return (
    <TableSessionProvider>
      <EditorSceneProvider>
        <CampaignObservatory landing />
      </EditorSceneProvider>
    </TableSessionProvider>
  );
}
