import { SignInForm } from "@/features/auth/SignInForm";

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; as?: string }> }) {
  const sp = await searchParams;
  return <SignInForm as="student" {...(sp.next ? { next: sp.next } : {})} callbackError={sp.error === "callback"} />;
}
