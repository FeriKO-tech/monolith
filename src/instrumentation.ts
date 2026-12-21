// ECHOLITH — Next.js Instrumentation Hook (Node.js Runtime Guards & Graceful Shutdown)
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNodeRuntimeGuards } = await import('@/lib/nodeRuntimeGuard');
    const { registerGracefulShutdownHandlers } = await import('@/lib/observability/shutdown');
    registerNodeRuntimeGuards();
    registerGracefulShutdownHandlers();
  }
}
