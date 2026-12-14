let counter = 0;

/** The next entry id for this process. Ids only have to be unique inside one store. */
export function nextEntryId(): string {
  counter += 1;
  return `entry-${String(counter).padStart(6, "0")}`;
}
