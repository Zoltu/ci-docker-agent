// This module is the shared label vocabulary, so it stays import-free: every consumer can depend on it without inheriting a dependency.
// The workflow's gate expression, the README's trigger-label prose, and the README's `Reviewer - <Name>` wording spell these values out, so a change here has to change them too.
export const REVIEW_START_LABEL = "Review Start" as const

// The trigger label is matched ignoring case, so a label that differs from it only in case still starts a run.
const TRIGGER_LABEL_KEY = REVIEW_START_LABEL.toLowerCase()

export const REVIEWER_LABEL_PREFIX = "Reviewer - " as const

// Both patterns key on the leading word rather than on REVIEWER_LABEL_PREFIX, so a label whose prefix drifted is still caught when the real prefix changes.
const REVIEWER_WORD_PREFIX = /^reviewer/i
const REVIEW_WORD_WITH_HYPHEN = /^review\s*-/i

export function isTriggerLabel(value: string): boolean {
	return value.toLowerCase() === TRIGGER_LABEL_KEY
}

// Both patterns are deliberately loose, so an unrelated label such as `reviewer-needed` counts as a near miss.
// The agent selector, not this predicate, turns a near miss into a run failure.
export function isNearMissSelectorLabel(labelName: string): boolean {
	if (REVIEWER_WORD_PREFIX.test(labelName)) return true
	return REVIEW_WORD_WITH_HYPHEN.test(labelName)
}

// A selector label is consumed by the run it selected for, because one left behind would narrow the next run to a subset nobody asked for.
// The trigger label leads the returned list, so the removals leave the pull request without the label that starts a run even when a later removal fails.
// Every name in the returned list is one the pull request carries, so the run deletes the trigger label under the spelling the pull request lists and never asks GitHub to delete a label the pull request lacks.
// Removal keys on the exact prefix and validates nothing, so every label that carries the prefix is consumed before the run fails, even one that can select nothing (`Reviewer - Bogus`, `Reviewer - All`, `Reviewer - Aggregator`), while a near miss stays put to fail the next run too.
// GitHub keeps label names unique ignoring case, so at most one listed label matches the trigger label and the trigger label is removed once.
export function selectLabelNamesToRemove(labelNames: readonly string[]): readonly string[] {
	const listedTriggerLabelNames = labelNames.filter(isTriggerLabel)
	const selectorLabelNames = labelNames.filter(labelName => labelName.startsWith(REVIEWER_LABEL_PREFIX))

	return [...listedTriggerLabelNames, ...selectorLabelNames]
}
