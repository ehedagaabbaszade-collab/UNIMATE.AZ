import { Redirect } from "expo-router";

/** Home lives at /home (stack page); the first tab is AI Study. */
export default function Index() {
  return <Redirect href="/study" />;
}
