"use client";

import { loadCoursesWithImport, saveCourses } from "@unimate/core";
import { useUser } from "@/components/user";
import { localImport, useRemoteValue } from "@/lib/remote-value";
import { getBrowserClient } from "@/lib/supabase/browser";
import { EMPTY_COURSES, coursesKey, coursesStoreSchema } from "./store";

/** "My courses" stored per account on the server; a device-local copy from before sync is imported once. */
export function useCoursesStore() {
  const user = useUser();
  const local = localImport(coursesKey(user.id), coursesStoreSchema);
  return useRemoteValue({
    id: user.id,
    schema: coursesStoreSchema,
    initial: EMPTY_COURSES,
    load: () => {
      const sb = getBrowserClient();
      return loadCoursesWithImport(sb, user.id, local);
    },
    save: (prev, next) => saveCourses(getBrowserClient(), user.id, prev, next),
  });
}
