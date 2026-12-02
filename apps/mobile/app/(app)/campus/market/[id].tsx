import { useLocalSearchParams } from "expo-router";
import { ListingScreen } from "../../../../src/features/campus/ListingScreen";

export default function ListingRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ListingScreen id={String(id)} />;
}
