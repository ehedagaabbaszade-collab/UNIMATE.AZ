import { loadCoursesWithImport, saveCourses } from "@unimate/core";
import { localImport, useRemoteValue } from "../../lib/remote-value";
import { useUser } from "../../state/session";
import { EMPTY_COURSES, coursesKey, coursesStoreSchema } from "./store";

/** "My courses" stored per account on the server; a device-local copy from before sync is imported once. */
export function useCoursesStore() {
  const { user, supabase: sb } = useUser();
  const local = localImport(coursesKey(user.id), coursesStoreSchema);
  return useRemoteValue({
    id: user.id,
    schema: coursesStoreSchema,
    initial: EMPTY_COURSES,
    load: () => loadCoursesWithImport(sb, user.id, local),
    save: (prev, next) => saveCourses(sb, user.id, prev, next),
  });
}
