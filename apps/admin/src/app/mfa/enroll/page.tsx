import { MfaEnroll } from "../../../features/auth/MfaEnroll";

export default async function MfaEnrollPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="center-page" id="main">
      <div className="auth__card">
        <MfaEnroll {...(sp.next ? { next: sp.next } : {})} />
      </div>
    </main>
  );
}
