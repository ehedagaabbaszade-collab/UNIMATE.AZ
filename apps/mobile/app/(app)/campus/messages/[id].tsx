import { useLocalSearchParams } from "expo-router";
import { ThreadScreen } from "../../../../src/features/campus/ThreadScreen";

export default function ThreadRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ThreadScreen id={String(id)} />;
}
