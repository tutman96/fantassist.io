export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { registerMcpOTel } = await import("mcp-handler/otel");
  registerMcpOTel({
    serviceName: process.env.VERCEL_PROJECT_NAME ?? "fantassist-io",
  });
}
