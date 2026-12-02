import { describe, it, expect } from "bun:test"
import { REVIEW_START_LABEL, isTriggerLabel, selectLabelNamesToRemove } from "../source/labels.mts"
import { selectorLabel } from "./helpers.mts"

describe("isTriggerLabel", () => {
	describe("accepted spellings", () => {
		it("accepts the review start label itself", () => {
			expect(isTriggerLabel(REVIEW_START_LABEL)).toBe(true)
		})

		it("accepts a lowercased spelling", () => {
			expect(isTriggerLabel(REVIEW_START_LABEL.toLowerCase())).toBe(true)
		})

		it("accepts an uppercased spelling", () => {
			expect(isTriggerLabel(REVIEW_START_LABEL.toUpperCase())).toBe(true)
		})

		it("accepts a spelling whose capitalization varies per letter", () => {
			expect(isTriggerLabel("rEvIeW sTaRt")).toBe(true)
		})
	})

	describe("other values", () => {
		it("rejects a label whose words are swapped", () => {
			expect(isTriggerLabel("Start Review")).toBe(false)
		})

		it("rejects a pluralized label", () => {
			expect(isTriggerLabel("Review Starts")).toBe(false)
		})

		it("rejects the review start label with trailing whitespace", () => {
			// Ignoring case is the only tolerance, so a value that differs by anything else stays a mismatch.
			expect(isTriggerLabel(`${REVIEW_START_LABEL} `)).toBe(false)
		})

		it("rejects an empty value", () => {
			expect(isTriggerLabel("")).toBe(false)
		})
	})
})

describe("selectLabelNamesToRemove", () => {
	describe("trigger label", () => {
		it("removes the trigger label when it is the only label", () => {
			expect(selectLabelNamesToRemove([REVIEW_START_LABEL])).toEqual([REVIEW_START_LABEL])
		})

		it("removes nothing when the pull request carries no labels", () => {
			expect(selectLabelNamesToRemove([])).toEqual([])
		})

		it("removes the trigger label first even when it is listed last", () => {
			expect(selectLabelNamesToRemove([selectorLabel("Security"), REVIEW_START_LABEL])).toEqual([REVIEW_START_LABEL, selectorLabel("Security")])
		})

		it("removes the trigger label under the spelling the pull request lists when that spelling differs from 'Review Start' in case", () => {
			// A pull request carries the trigger label once, under the spelling it was added with, so the returned name has to be that spelling rather than the constant.
			const labelNames = ["rEvIeW sTaRt", selectorLabel("Security")]

			expect(selectLabelNamesToRemove(labelNames)).toEqual(["rEvIeW sTaRt", selectorLabel("Security")])
		})
	})

	describe("selector labels", () => {
		it("removes every selector label after the trigger label, in the order the pull request lists them", () => {
			const labelNames = [REVIEW_START_LABEL, selectorLabel("Security"), selectorLabel("Architect")]

			expect(selectLabelNamesToRemove(labelNames)).toEqual([REVIEW_START_LABEL, selectorLabel("Security"), selectorLabel("Architect")])
		})

		it("removes a selector label that no run could honour, because removal runs before validation", () => {
			const labelNames = [REVIEW_START_LABEL, selectorLabel("Bogus"), selectorLabel("All"), selectorLabel("Aggregator")]

			expect(selectLabelNamesToRemove(labelNames)).toEqual([REVIEW_START_LABEL, selectorLabel("Bogus"), selectorLabel("All"), selectorLabel("Aggregator")])
		})

		it("removes a selector label whose agent name keeps the prefix spacing", () => {
			expect(selectLabelNamesToRemove([selectorLabel(" Bug Hunter")])).toEqual([selectorLabel(" Bug Hunter")])
		})
	})

	describe("labels that are not selectors", () => {
		it("keeps unrelated labels in place", () => {
			expect(selectLabelNamesToRemove([REVIEW_START_LABEL, "bug", "documentation", "review pending", "needs-review"])).toEqual([REVIEW_START_LABEL])
		})

		it("removes the trigger label and no other label when no selector is present", () => {
			expect(selectLabelNamesToRemove(["bug", REVIEW_START_LABEL, "documentation"])).toEqual([REVIEW_START_LABEL])
		})
	})

	describe("near-miss spellings", () => {
		it("keeps every near-miss spelling, because removal keys on the exact prefix", () => {
			const nearMissLabelNames = ["reviewer - Security", "Reviewers - Security", "Reviewer- Security", "Reviewer -Security", "Review - Security", "reviewer-pending", "review-needed"]

			expect(selectLabelNamesToRemove([REVIEW_START_LABEL, ...nearMissLabelNames])).toEqual([REVIEW_START_LABEL])
		})

		it("keeps a near miss while removing the selector labels around it", () => {
			const labelNames = [selectorLabel("Security"), "Reviewer- Architect", selectorLabel("Defender")]

			expect(selectLabelNamesToRemove(labelNames)).toEqual([selectorLabel("Security"), selectorLabel("Defender")])
		})
	})
})
