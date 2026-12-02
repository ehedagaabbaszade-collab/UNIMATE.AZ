import { notFound } from "next/navigation";
import { MessagesPage } from "@/features/campus/MessagesPage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CampusThreadRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <MessagesPage id={id.toLowerCase()} />;
}
