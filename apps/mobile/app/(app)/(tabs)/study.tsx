import { Platform } from "react-native";
import { TabInsetContext, useTabBarClearance } from "../../../src/components/Glass";
import { DocumentsScreen } from "../../../src/features/documents/DocumentsScreen";

/** Root tab: the tab bar stays visible. iOS: the bar floats over content, so Screen pads by the clearance. Android: the native content area already ends above the bar. */
export default function Study() {
  const clearance = useTabBarClearance();
  return (
    <TabInsetContext.Provider value={Platform.OS === "ios" ? clearance : 0}>
      <DocumentsScreen root />
    </TabInsetContext.Provider>
  );
}
