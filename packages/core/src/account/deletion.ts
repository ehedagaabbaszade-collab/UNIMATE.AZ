/** Requests account deletion; only once the server accepted it are this device's local originals purged (best effort). */
export async function requestDeletion(rpc: () => PromiseLike<{ error: unknown }>, uid: string, purge: (uid: string) => void | Promise<void>): Promise<boolean> {
  const { error } = await rpc();
  if (error) return false;
  try {
    await purge(uid);
  } catch {
    /* local purge failure must not mask the accepted request */
  }
  return true;
}
