export interface EvidenceCheckpoint {
  readonly revision: string;
  readonly questions: readonly string[];
  readonly verifiedVisible: readonly { readonly question: string; readonly revision: string }[];
}

export async function runEvidenceCheckpoint<T>(
  checkpoint: EvidenceCheckpoint,
  lookup: (questions: readonly string[]) => Promise<T>,
): Promise<{ readonly reused: readonly string[]; readonly searched: readonly string[]; readonly retrieved?: T }> {
  // The replay supplies this set explicitly. A saved transcript entry or a previous
  // tool result marked `found` is not proof of an answered, currently visible question.
  const visible = new Set(
    checkpoint.verifiedVisible.filter((entry) => entry.revision === checkpoint.revision).map((entry) => entry.question),
  );
  const reused = checkpoint.questions.filter((question) => visible.has(question));
  const searched = checkpoint.questions.filter((question) => !visible.has(question));
  return searched.length === 0 ? { reused, searched } : { reused, searched, retrieved: await lookup(searched) };
}
