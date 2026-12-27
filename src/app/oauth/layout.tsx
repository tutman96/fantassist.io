import { CloudSyncProvider } from "@/features/cloud/cloud-context";

export default function OAuthLayout({ children }: { readonly children: React.ReactNode }) {
  return <CloudSyncProvider>{children}</CloudSyncProvider>;
}
