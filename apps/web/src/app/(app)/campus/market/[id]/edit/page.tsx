import { notFound } from "next/navigation";
import { ListingFormPage } from "@/features/campus/MarketPages";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CampusEditListingRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <ListingFormPage id={id.toLowerCase()} />;
}
