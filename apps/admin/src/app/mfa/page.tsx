import { MfaChallenge } from "../../features/auth/MfaChallenge";

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="center-page" id="main">
      <div className="auth__card">
        <MfaChallenge {...(sp.next ? { next: sp.next } : {})} />
      </div>
    </main>
  );
}
