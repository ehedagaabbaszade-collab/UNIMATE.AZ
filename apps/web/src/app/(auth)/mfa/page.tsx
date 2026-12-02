import { MfaChallenge } from "@/features/auth/MfaChallenge";

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const sp = await searchParams;
  return <MfaChallenge {...(sp.next ? { next: sp.next } : {})} />;
}
