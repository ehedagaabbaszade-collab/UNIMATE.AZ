import { notFound } from "next/navigation";
import { ListingPage } from "@/features/campus/MarketPages";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CampusListingRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <ListingPage id={id.toLowerCase()} />;
}
