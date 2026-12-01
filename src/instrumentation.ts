// MONOLITH — Next.js Instrumentation Hook (Node.js Runtime Guard Loader)
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNodeRuntimeGuards } = await import('@/lib/nodeRuntimeGuard');
    registerNodeRuntimeGuards();
  }
}
