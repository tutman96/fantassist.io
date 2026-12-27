import { CloudSyncProvider } from "@/features/cloud/cloud-context";
import { EditorSceneProvider } from "@/features/scenes/editor-scene-context";
import { TableSessionProvider } from "@/features/table/table-session-context";

export default function CampaignsLayout({ children }: LayoutProps<"/campaigns">) {
  return (
    <TableSessionProvider>
      <EditorSceneProvider>
        <CloudSyncProvider>{children}</CloudSyncProvider>
      </EditorSceneProvider>
    </TableSessionProvider>
  );
}
