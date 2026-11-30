import { describe, it, expect } from "bun:test"
import { buildAgentPrompt, deriveReviewerRun, findAggregator, getAgents, resolveAgents, selectableAgentNames, selectAgentNamesFromLabels, type Agent, type AgentReader, type PromptAgents, type PromptMessage } from "../source/agents.mts"
import { REVIEWER_LABEL_PREFIX, REVIEW_START_LABEL } from "../source/labels.mts"
import { BUILTIN_AGENTS_DIRECTORY } from "../source/paths.mts"
import { makeAgent, makeBaseCommitContext, selectorLabel } from "./helpers.mts"

const SAMPLE_DIFF = [
	"diff --git a/src/file.ts b/src/file.ts",
	"--- a/src/file.ts",
	"+++ b/src/file.ts",
	"@@ -1 +1 @@",
	"-old",
	"+new",
].join("\n")

const availableAgentNames = ["Architect", "Bug Hunter", "Defender", "Security", "Default"]

// The near-miss failure is asserted in full, so a message that dropped the required spelling or the offending label fails the test.
function nearMissSelectorMessage(labelName: string): string {
	return `Invalid selector label "${labelName}": a selector label must be spelled "${REVIEWER_LABEL_PREFIX}<Name>", with a capital "R", a spaced hyphen, and <Name> matching an agent prompt file name exactly and case-sensitively. Remove the label or correct its spelling.`
}

function filterByRole(messages: readonly PromptMessage[], role: "system" | "user"): string[] {
	return messages.filter(m => m.role === role).map(m => m.content)
}

const workspaceDirectory = "/test/workspace"

function makeRecordingReadAgents(agentsByDirectory: Map<string, readonly Agent[]>, readDirectories: string[] = []): AgentReader {
	return async (directory) => {
		const agents = agentsByDirectory.get(directory)
		if (agents === undefined) throw new Error(`Unexpected readAgents directory: ${directory}`)
		readDirectories.push(directory)
		return [...agents]
	}
}

describe("buildAgentPrompt", () => {
	describe("message structure", () => {
		it("places agent instructions in a system message", () => {
			const agent = makeAgent({ prompt: "You are a reviewer." })
			const result = buildAgentPrompt(agent, makeBaseCommitContext(), "")

			expect(result[0]).toEqual({ role: "system", content: "You are a reviewer." })
		})

		it("places file list header in a system message", () => {
			const agent = makeAgent()
			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md", "src/index.ts"],
			}), "")

			expect(result).toContainEqual({ role: "system", content: "=== Repository Files (Base Commit) ===" })
		})

		it("places file list content in a user message", () => {
			const agent = makeAgent()
			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md", "src/index.ts"],
			}), "")

			expect(result).toContainEqual({ role: "user", content: "- README.md\n- src/index.ts" })
		})

		it("places diff header in a system message", () => {
			const agent = makeAgent()
			const result = buildAgentPrompt(agent, makeBaseCommitContext(), SAMPLE_DIFF)

			expect(result).toContainEqual({ role: "system", content: "=== Changeset Diffs ===" })
		})

		it("places diff content in a user message", () => {
			const agent = makeAgent()
			const result = buildAgentPrompt(agent, makeBaseCommitContext(), SAMPLE_DIFF)

			expect(result).toContainEqual({ role: "user", content: SAMPLE_DIFF })
		})

		it("places agent feedback header in a system message", () => {
			const agent = makeAgent()
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")

			const result = buildAgentPrompt(agent, makeBaseCommitContext(), "", inputs)

			expect(result).toContainEqual({ role: "system", content: "=== Agent Feedback ===" })
		})

		it("places each agent name in a system message and output in a user message", () => {
			const agent = makeAgent()
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")
			inputs.set("StyleAgent", "Use camelCase")

			const result = buildAgentPrompt(agent, makeBaseCommitContext(), "", inputs)

			expect(result).toContainEqual({ role: "system", content: "=== Agent: SecurityAgent ===" })
			expect(result).toContainEqual({ role: "user", content: "Found a vulnerability" })
			expect(result).toContainEqual({ role: "system", content: "=== Agent: StyleAgent ===" })
			expect(result).toContainEqual({ role: "user", content: "Use camelCase" })
		})

		it("does not include agent feedback when agentInputs is empty", () => {
			const agent = makeAgent()
			const inputs = new Map<string, string>()

			const result = buildAgentPrompt(agent, makeBaseCommitContext(), "", inputs)

			const systemContents = filterByRole(result, "system")
			expect(systemContents).not.toContain("=== Agent Feedback ===")
		})

		it("does not include agent feedback when agentInputs is undefined", () => {
			const agent = makeAgent()

			const result = buildAgentPrompt(agent, makeBaseCommitContext(), "")

			const systemContents = filterByRole(result, "system")
			expect(systemContents).not.toContain("=== Agent Feedback ===")
		})
	})

	describe("message ordering", () => {
		it("places agent instructions before all other messages", () => {
			const agent = makeAgent({ prompt: "You are a reviewer." })
			const result = buildAgentPrompt(agent, makeBaseCommitContext(), SAMPLE_DIFF)

			expect(result[0]!.role).toBe("system")
			expect(result[0]!.content).toBe("You are a reviewer.")
		})

		it("places file list before diff", () => {
			const agent = makeAgent()
			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md"],
			}), SAMPLE_DIFF)

			const fileHeaderIndex = result.findIndex(m => m.content === "=== Repository Files (Base Commit) ===")
			const diffHeaderIndex = result.findIndex(m => m.content === "=== Changeset Diffs ===")
			expect(fileHeaderIndex).toBeLessThan(diffHeaderIndex)
		})

		it("places diff before agent feedback", () => {
			const agent = makeAgent()
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")

			const result = buildAgentPrompt(agent, makeBaseCommitContext(), SAMPLE_DIFF, inputs)

			const diffHeaderIndex = result.findIndex(m => m.content === "=== Changeset Diffs ===")
			const feedbackHeaderIndex = result.findIndex(m => m.content === "=== Agent Feedback ===")
			expect(diffHeaderIndex).toBeLessThan(feedbackHeaderIndex)
		})

		it("alternates system headers with user content", () => {
			const agent = makeAgent()
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")

			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md"],
			}), SAMPLE_DIFF, inputs)

			for (let i = 1; i < result.length; i++) {
				const prev = result[i - 1]!.role
				const curr = result[i]!.role
				if (!((prev === "system" && (curr === "system" || curr === "user")) || (prev === "user" && curr === "system"))) {
					throw new Error(`Unexpected role transition at index ${i}: ${prev} -> ${curr}`)
				}
			}
		})
	})

	describe("trust boundary", () => {
		it("never puts untrusted content in system messages", () => {
			const agent = makeAgent({ prompt: "You are a reviewer." })
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")

			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md"],
			}), SAMPLE_DIFF, inputs)

			const systemContents = filterByRole(result, "system")
			for (const content of systemContents) {
				expect(content).not.toContain("-old")
				expect(content).not.toContain("+new")
				expect(content).not.toContain("- README.md")
				expect(content).not.toContain("Found a vulnerability")
			}
		})

		it("never puts system-controlled headers in user messages", () => {
			const agent = makeAgent({ prompt: "You are a reviewer." })
			const inputs = new Map<string, string>()
			inputs.set("SecurityAgent", "Found a vulnerability")

			const result = buildAgentPrompt(agent, makeBaseCommitContext({
				fileList: ["README.md"],
			}), SAMPLE_DIFF, inputs)

			const userContents = filterByRole(result, "user")
			for (const content of userContents) {
				expect(content).not.toContain("=== Repository Files")
				expect(content).not.toContain("=== Changeset Diffs")
				expect(content).not.toContain("=== Agent Feedback")
				expect(content).not.toContain("=== Agent:")
				expect(content).not.toContain("You are a reviewer.")
			}
		})
	})
})

describe("selectableAgentNames", () => {
	it("excludes the aggregator so no available-agent message advertises it", () => {
		const offered = selectableAgentNames({
			userAgents: [makeAgent({ name: "Security" })],
			builtinAgents: [makeAgent({ name: "Default" }), makeAgent({ name: "Aggregator" })],
		})

		expect(offered).toEqual(["Security", "Default"])
	})

	it("excludes the aggregator in any capitalization", () => {
		const offered = selectableAgentNames({ userAgents: [], builtinAgents: [makeAgent({ name: "aggregator" }), makeAgent({ name: "Default" })] })

		expect(offered).toEqual(["Default"])
	})

	it("names a user agent that shadows a builtin name once", () => {
		const offered = selectableAgentNames({
			userAgents: [makeAgent({ name: "Default", prompt: "User default prompt." })],
			builtinAgents: [makeAgent({ name: "Default", prompt: "Builtin default prompt." })],
		})

		expect(offered).toEqual(["Default"])
	})

	it("names a user agent that shadows a builtin name in different capitalization once", () => {
		const offered = selectableAgentNames({ userAgents: [makeAgent({ name: "default" })], builtinAgents: [makeAgent({ name: "Default" })] })

		expect(offered).toEqual(["default"])
	})

	it("lists user agents before builtin agents", () => {
		const offered = selectableAgentNames({ userAgents: [makeAgent({ name: "Security" })], builtinAgents: [makeAgent({ name: "Architect" })] })

		expect(offered).toEqual(["Security", "Architect"])
	})

	it("returns nothing when every agent is the aggregator", () => {
		expect(selectableAgentNames({ userAgents: [makeAgent({ name: "Aggregator" })], builtinAgents: [makeAgent({ name: "aggregator" })] })).toEqual([])
	})

	it("rejects two prompt files whose names differ only by case", () => {
		// A selector label matches a name case-sensitively against this list, so a list built from both files would accept the label and run only the one the map kept.
		expect(() => selectableAgentNames({
			userAgents: [makeAgent({ name: "Security" }), makeAgent({ name: "security", prompt: "Lowercase prompt." })],
			builtinAgents: [],
		})).toThrow('Duplicate agent prompt file names: "Security" and "security". Two prompt files whose names differ only by case are one reviewer, so only one of them would ever run; rename or delete one of them.')
	})

	it("rejects two builtin prompt files whose names differ only by case", () => {
		expect(() => selectableAgentNames({
			userAgents: [],
			builtinAgents: [makeAgent({ name: "Security" }), makeAgent({ name: "SECURITY" })],
		})).toThrow('Duplicate agent prompt file names: "Security" and "SECURITY"')
	})
})

describe("selectAgentNamesFromLabels", () => {
	describe("no selector", () => {
		it("returns 'run all agents' when no label is present", () => {
			expect(selectAgentNamesFromLabels([], availableAgentNames)).toBe("run all agents")
		})

		it("ignores the trigger label", () => {
			expect(selectAgentNamesFromLabels([REVIEW_START_LABEL], availableAgentNames)).toBe("run all agents")
		})

		it("ignores a label that does not look like a selector", () => {
			expect(selectAgentNamesFromLabels([REVIEW_START_LABEL, "bug", "documentation"], availableAgentNames)).toBe("run all agents")
		})

		it("ignores a label whose shortened selector word is not followed by a hyphen", () => {
			expect(selectAgentNamesFromLabels([REVIEW_START_LABEL, "review pending", "needs-review"], availableAgentNames)).toBe("run all agents")
		})
	})

	describe("near-miss spellings", () => {
		it("fails when the prefix differs only in capitalization", () => {
			expect(() => selectAgentNamesFromLabels(["reviewer - Security"], availableAgentNames)).toThrow(nearMissSelectorMessage("reviewer - Security"))
		})

		it("fails on a pluralized prefix", () => {
			expect(() => selectAgentNamesFromLabels(["Reviewers - Security"], availableAgentNames)).toThrow(nearMissSelectorMessage("Reviewers - Security"))
		})

		it("fails when the space before the hyphen is missing", () => {
			expect(() => selectAgentNamesFromLabels(["Reviewer- Security"], availableAgentNames)).toThrow(nearMissSelectorMessage("Reviewer- Security"))
		})

		it("fails when the space after the hyphen is missing", () => {
			expect(() => selectAgentNamesFromLabels(["Reviewer -Security"], availableAgentNames)).toThrow(nearMissSelectorMessage("Reviewer -Security"))
		})

		it("fails on a shortened selector word", () => {
			expect(() => selectAgentNamesFromLabels(["Review - Security"], availableAgentNames)).toThrow(nearMissSelectorMessage("Review - Security"))
		})

		it("fails on a label that only begins with the selector word", () => {
			expect(() => selectAgentNamesFromLabels(["reviewer-pending"], availableAgentNames)).toThrow(nearMissSelectorMessage("reviewer-pending"))
		})

		it("fails on a label that begins with the shortened selector word and a hyphen", () => {
			expect(() => selectAgentNamesFromLabels(["review-needed"], availableAgentNames)).toThrow(nearMissSelectorMessage("review-needed"))
		})

		it("fails instead of selecting every agent", () => {
			// The failure mode this guards against is a run that reviews with every agent because the near-miss label selected nothing.
			expect(() => selectAgentNamesFromLabels([REVIEW_START_LABEL, "reviewer - Security"], availableAgentNames)).toThrow()
		})

		it("fails even when a valid selector is also present", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Security"), "Reviewers - Style"], availableAgentNames)).toThrow(nearMissSelectorMessage("Reviewers - Style"))
		})

		it("fails on a selector label with no agent name at all", () => {
			expect(() => selectAgentNamesFromLabels(["Reviewer -"], availableAgentNames)).toThrow(nearMissSelectorMessage("Reviewer -"))
		})

		it("escapes control characters in a rejected near-miss label name", () => {
			expect(() => selectAgentNamesFromLabels(["Reviewers - Evil\nFORGED\u2028NEXT"], availableAgentNames)).toThrow(`Invalid selector label "Reviewers - Evil\\u000aFORGED\\u2028NEXT": a selector label must be spelled "${REVIEWER_LABEL_PREFIX}<Name>"`)
		})
	})

	describe("specific selectors", () => {
		it("selects a single named agent", () => {
			expect(selectAgentNamesFromLabels([selectorLabel("Security")], availableAgentNames)).toEqual(["Security"])
		})

		it("preserves spaces inside the selected agent name", () => {
			expect(selectAgentNamesFromLabels([selectorLabel("Bug Hunter")], availableAgentNames)).toEqual(["Bug Hunter"])
		})

		it("selects every agent named by a selector label", () => {
			const selection = selectAgentNamesFromLabels([selectorLabel("Security"), REVIEW_START_LABEL, selectorLabel("Architect")], availableAgentNames)
			// Agents run concurrently, so only the selected set is contract; the order the labels happen to be in is not.
			if (selection === "run all agents") throw new Error("Expected the selector labels to name agents instead of falling back to every reviewer")

			expect([...selection].sort()).toEqual(["Architect", "Security"])
		})

		it("selects a builtin agent by name", () => {
			expect(selectAgentNamesFromLabels([selectorLabel("Default")], availableAgentNames)).toEqual(["Default"])
		})
	})

	describe("validation errors", () => {
		it("throws when the label name differs from the agent name only in case", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Bug Hunter")], ["bug hunter"])).toThrow("names no available agent")
		})

		it("lists the available agents when the label names an unknown agent", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Nope")], availableAgentNames)).toThrow(`Invalid selector label "${selectorLabel("Nope")}": it names no available agent, and a label's agent name is matched case-sensitively. Available agents: Architect, Bug Hunter, Defender, Security, Default.`)
		})

		it("escapes control characters in a rejected unknown selector label name", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Nope\nFORGED\u2028NEXT")], availableAgentNames)).toThrow(`Invalid selector label "${REVIEWER_LABEL_PREFIX}Nope\\u000aFORGED\\u2028NEXT": it names no available agent`)
		})

		it("escapes control characters in the available agent names it lists", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Nope")], ["Architect\nFORGED"])).toThrow("Available agents: Architect\\u000aFORGED.")
		})

		it("rejects the Aggregator selector without reporting it as an unknown agent", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Aggregator")], availableAgentNames)).toThrow(`"${selectorLabel("Aggregator")}" is a configuration error`)
		})

		it("rejects the Aggregator selector before checking whether the name is available", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Aggregator")], ["Architect"])).toThrow("the Aggregator always runs last automatically")
		})

		it("reports a label whose agent name only starts with the aggregator name as an unknown selector", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("Aggregator\nFORGED")], availableAgentNames)).toThrow(`Invalid selector label "${REVIEWER_LABEL_PREFIX}Aggregator\\u000aFORGED": it names no available agent`)
		})

		it("rejects a lowercased aggregator selector with the aggregator failure rather than the unknown-selector failure", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel("aggregator")], availableAgentNames)).toThrow(`"${selectorLabel("aggregator")}" is a configuration error: the Aggregator always runs last automatically and must not be selected. Remove the label.`)
		})

		it("throws when the selector has extra whitespace after the prefix", () => {
			expect(() => selectAgentNamesFromLabels([selectorLabel(" Bug Hunter")], availableAgentNames)).toThrow("names no available agent")
		})
	})
})

describe("resolveAgents", () => {
	it("resolves named agents from user directory first", () => {
		const result = resolveAgents(["SecurityAgent"], {
			userAgents: [{ name: "SecurityAgent", prompt: "User security prompt" }],
			builtinAgents: [{ name: "SecurityAgent", prompt: "Builtin security prompt" }],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.prompt).toBe("User security prompt")
	})

	it("resolves named agents from builtin directory when not in user directory", () => {
		const result = resolveAgents(["Default"], {
			userAgents: [],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.prompt).toBe("Default prompt")
	})

	it("throws for unresolved agent names", () => {
		expect(() => resolveAgents(["NonExistent"], { userAgents: [], builtinAgents: [] })).toThrow("Unresolved agents: NonExistent")
	})

	it("throws for unresolved names even when some agents resolve", () => {
		expect(() => resolveAgents(["SecurityAgent", "NonExistent"], {
			userAgents: [{ name: "SecurityAgent", prompt: "Security prompt" }],
			builtinAgents: [],
		})).toThrow("Unresolved agents: NonExistent")
	})

	it("reports the aggregator as a selection error rather than an unresolved name", () => {
		expect(() => resolveAgents(["Aggregator"], {
			userAgents: [],
			builtinAgents: [{ name: "Aggregator", prompt: "Aggregator prompt" }],
		})).toThrow('"Aggregator" is a configuration error: the Aggregator always runs last automatically and must not be selected. Remove it from AGENTS.')
	})

	it("reports the aggregator selection error in any capitalization", () => {
		expect(() => resolveAgents(["aggregator"], {
			userAgents: [],
			builtinAgents: [{ name: "Aggregator", prompt: "Aggregator prompt" }],
		})).toThrow('"aggregator" is a configuration error: the Aggregator always runs last automatically')
	})

	it("resolves agent names case-insensitively", () => {
		const result = resolveAgents(["securityagent"], {
			userAgents: [{ name: "SecurityAgent", prompt: "Security prompt" }],
			builtinAgents: [],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.name).toBe("SecurityAgent")
	})

	it("throws for duplicate agent names", () => {
		expect(() => resolveAgents(["SecurityAgent", "SecurityAgent"], {
			userAgents: [{ name: "SecurityAgent", prompt: "Security prompt" }],
			builtinAgents: [],
		})).toThrow('Duplicate agent name: "SecurityAgent"')
	})

	it("throws for case-insensitive duplicate agent names", () => {
		expect(() => resolveAgents(["SecurityAgent", "securityagent"], {
			userAgents: [{ name: "SecurityAgent", prompt: "Security prompt" }],
			builtinAgents: [],
		})).toThrow('Duplicate agent name: "securityagent"')
	})

	it("escapes an AGENTS name that would forge a line in the duplicate message", () => {
		// A requested name can carry a newline, and this message reaches the Actions log.
		const hostileName = "Security\u000aFORGED LOG LINE"

		expect(() => resolveAgents([hostileName, hostileName], {
			userAgents: [{ name: hostileName, prompt: "Hostile prompt" }],
			builtinAgents: [],
		})).toThrow("Duplicate agent name: \"Security\\u000aFORGED LOG LINE\"")
	})

	it("escapes an AGENTS name that would forge a line in the unresolved message", () => {
		expect(() => resolveAgents(["Evil\u000aFORGED LOG LINE"], { userAgents: [], builtinAgents: [] })).toThrow(
			"Unresolved agents: Evil\\u000aFORGED LOG LINE. Each name must match a markdown file in .ci-agents/ or the built-in agents directory"
		)
	})

	it("throws for a named selection when the prompt directory holds two files that differ only by case", () => {
		// A named selection resolves against one of the two files, so without this the run reviews with a prompt the maintainer wrote the other one of and reports a full review.
		expect(() => resolveAgents(["Security"], {
			userAgents: [{ name: "Security", prompt: "Security prompt" }, { name: "security", prompt: "Lowercase prompt" }],
			builtinAgents: [],
		})).toThrow('Duplicate agent prompt file names: "Security" and "security"')
	})

	it("reports two prompt files that differ only by case before a selector label that names no agent", () => {
		// The prompt directories are validated before the selector labels are read, so a pull request carrying both misconfigurations reports the two prompt files rather than the label.
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Security", prompt: "Security prompt" }, { name: "security", prompt: "Lowercase prompt" }],
			builtinAgents: [],
		}
		const resolveSelection = () => resolveAgents(selectAgentNamesFromLabels(["Reviewer - Nope"], selectableAgentNames(promptAgents)), promptAgents)

		expect(resolveSelection).toThrow('Duplicate agent prompt file names: "Security" and "security"')
		expect(resolveSelection).not.toThrow("Invalid selector label")
	})

	describe("run all agents", () => {
		it("names every user agent in the order the directory listed them", () => {
			const agents = resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "Bug Hunter" }), makeAgent({ name: "Security" })],
				builtinAgents: [],
			})

			expect(agents.map(agent => agent.name)).toEqual(["Bug Hunter", "Security"])
		})

		it("excludes the aggregator, which always runs last", () => {
			const agents = resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "Security" }), makeAgent({ name: "Aggregator" })],
				builtinAgents: [],
			})

			expect(agents.map(agent => agent.name)).toEqual(["Security"])
		})

		it("excludes the aggregator in any capitalization", () => {
			const agents = resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "aggregator" }), makeAgent({ name: "Security" })],
				builtinAgents: [],
			})

			expect(agents.map(agent => agent.name)).toEqual(["Security"])
		})

		it("rejects two prompt files that differ only by case, because one of them could never run", () => {
			// Resolution matches a requested name case-insensitively, so a run that accepted both names would review with one prompt where a maintainer wrote two and never learn about it.
			expect(() => resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "Security" }), makeAgent({ name: "security", prompt: "Lowercase prompt." })],
				builtinAgents: [],
			})).toThrow('Duplicate agent prompt file names: "Security" and "security"')
		})

		it("escapes a prompt file name that would forge a line in the duplicate message", () => {
			expect(() => resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "Evil\u000aFORGED LOG LINE" }), makeAgent({ name: "EVIL\u000aFORGED LOG LINE" })],
				builtinAgents: [],
			})).toThrow('Duplicate agent prompt file names: "Evil\\u000aFORGED LOG LINE" and "EVIL\\u000aFORGED LOG LINE"')
		})

		it("falls back to the built-in Default reviewer when the repository ships no agent prompt", () => {
			const agents = resolveAgents("run all agents", {
				userAgents: [],
				builtinAgents: [makeAgent({ name: "Default" }), makeAgent({ name: "Aggregator" })],
			})

			expect(agents.map(agent => agent.name)).toEqual(["Default"])
		})

		it("falls back to the built-in Default reviewer when every prompt is the aggregator", () => {
			const agents = resolveAgents("run all agents", {
				userAgents: [makeAgent({ name: "Aggregator" })],
				builtinAgents: [makeAgent({ name: "Default" }), makeAgent({ name: "Aggregator" })],
			})

			expect(agents.map(agent => agent.name)).toEqual(["Default"])
		})
	})
})

describe("deriveReviewerRun", () => {
	it("claims a full run when 'run all agents' resolves every repository prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const run = deriveReviewerRun("run all agents", promptAgents)

		expect(run.agents.map(agent => agent.name)).toEqual(["Bug Hunter", "Security"])
		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 2 })
	})

	it("claims a full run of the built-in Default when the repository ships no prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }, { name: "Aggregator", prompt: "Aggregator prompt" }],
		}
		const run = deriveReviewerRun("run all agents", promptAgents)

		expect(run.agents.map(agent => agent.name)).toEqual(["Default"])
		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 1 })
	})

	it("adds no builtin reviewer to a set of user agents", () => {
		// A builtin reviewer is never part of a run without selectors unless the repository ships no prompt of its own, so counting it would make every full review look partial.
		const run = deriveReviewerRun("run all agents", {
			userAgents: [makeAgent({ name: "Security" })],
			builtinAgents: [makeAgent({ name: "Default" }), makeAgent({ name: "Architect" })],
		})

		expect(run.agents.map(agent => agent.name)).toEqual(["Security"])
		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 1 })
	})

	it("claims a full run when an explicit selection names every repository prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const run = deriveReviewerRun(["Bug Hunter", "Security"], promptAgents)

		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 2 })
	})

	it("claims a full run of every reviewer that ran when a selection also adds the built-in Default", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const run = deriveReviewerRun(["Bug Hunter", "Security", "Default"], promptAgents)

		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 3 })
	})

	it("claims a partial run with every reviewer that ran, in selection order, against the reviewers the pull request could run", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }, { name: "Architect", prompt: "Architect prompt" }],
			builtinAgents: [],
		}
		const run = deriveReviewerRun(["Security", "Architect"], promptAgents)

		expect(run.coverage).toEqual({ kind: "partial", ranReviewerNames: ["Security", "Architect"], possibleReviewerCount: 3 })
	})

	it("claims a partial run when a selection names only a built-in reviewer", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const run = deriveReviewerRun(["Default"], promptAgents)

		// The denominator counts every reviewer the pull request could run, so a reviewer no bare run uses is measured against the two reference reviewers plus itself.
		expect(run.coverage).toEqual({ kind: "partial", ranReviewerNames: ["Default"], possibleReviewerCount: 3 })
	})

	it("claims a partial total above the number of reviewers that ran, whatever the selection", () => {
		// The total is every reviewer the pull request could run, so a partial claim whose total equalled its count would state complete coverage on the warning that denies it.
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const selections: readonly (readonly string[])[] = [[], ["Security"], ["Default"], ["Security", "Default"]]

		for (const selection of selections) {
			const coverage = deriveReviewerRun(selection, promptAgents).coverage
			if (coverage.kind !== "partial") throw new Error(`selection "${selection.join(", ")}" left no reviewer out`)
			expect(coverage.possibleReviewerCount).toBeGreaterThan(coverage.ranReviewerNames.length)
		}
	})

	it("claims a partial run of no reviewer when the selection names none", () => {
		// A separator-only `AGENTS` value parses to an empty selection, so the run reviews with the aggregator alone.
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const run = deriveReviewerRun([], promptAgents)

		expect(run.agents).toEqual([])
		expect(run.coverage).toEqual({ kind: "partial", ranReviewerNames: [], possibleReviewerCount: 1 })
	})

	it("claims a full run for a selection spelled in a different case", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Security", prompt: "Security prompt" }],
			builtinAgents: [],
		}
		const run = deriveReviewerRun(["security"], promptAgents)

		expect(run.agents.map(agent => agent.name)).toEqual(["Security"])
		expect(run.coverage).toEqual({ kind: "full", reviewerCount: 1 })
	})
})

describe("findAggregator", () => {
	it("returns user aggregator when it exists", () => {
		const aggregator = findAggregator({
			userAgents: [{ name: "Aggregator", prompt: "User aggregator" }],
			builtinAgents: [{ name: "Aggregator", prompt: "Builtin aggregator" }],
		})

		expect(aggregator.prompt).toBe("User aggregator")
	})

	it("returns builtin aggregator when no user aggregator exists", () => {
		const aggregator = findAggregator({
			userAgents: [],
			builtinAgents: [{ name: "Aggregator", prompt: "Builtin aggregator" }],
		})

		expect(aggregator.prompt).toBe("Builtin aggregator")
	})

	it("matches aggregator case-insensitively", () => {
		const aggregator = findAggregator({
			userAgents: [{ name: "aggregator", prompt: "Lowercase aggregator" }],
			builtinAgents: [],
		})

		expect(aggregator.name).toBe("aggregator")
	})

	it("throws when neither directory holds an aggregator prompt", () => {
		expect(() => findAggregator({
			userAgents: [{ name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})).toThrow("No aggregator agent found in .ci-agents/ or the built-in agents directory")
	})
})

describe("getAgents", () => {
	it("returns the agents of both prompt directories", async () => {
		const readAgents = makeRecordingReadAgents(new Map([
			[`${workspaceDirectory}/.ci-agents`, [{ name: "Security", prompt: "Security prompt" }]],
			[BUILTIN_AGENTS_DIRECTORY, [{ name: "Default", prompt: "Default prompt" }]],
		]))

		const promptAgents = await getAgents({ readAgents }, workspaceDirectory)

		expect(promptAgents).toEqual({
			userAgents: [{ name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})
	})

	it("reads each prompt directory exactly once", async () => {
		const readDirectories: string[] = []
		const readAgents = makeRecordingReadAgents(new Map([
			[`${workspaceDirectory}/.ci-agents`, []],
			[BUILTIN_AGENTS_DIRECTORY, []],
		]), readDirectories)

		await getAgents({ readAgents }, workspaceDirectory)

		expect(readDirectories).toEqual([`${workspaceDirectory}/.ci-agents`, BUILTIN_AGENTS_DIRECTORY])
	})
})
