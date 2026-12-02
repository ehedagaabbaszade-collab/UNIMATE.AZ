import { useLocalSearchParams } from "expo-router";
import { ListingFormScreen } from "../../../../src/features/campus/ListingFormScreen";

export default function ListingFormRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return <ListingFormScreen id={id ? String(id) : null} />;
}
