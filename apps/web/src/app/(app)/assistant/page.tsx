import { Suspense } from "react";
import { AssistantPage } from "@/features/assistant/AssistantPage";

export default function Page() {
  return (
    <Suspense>
      <AssistantPage />
    </Suspense>
  );
}
