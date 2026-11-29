import { describe, it, expect } from "bun:test"
import { createGetAgents, deriveReviewerCoverage, findAggregator, resolveAgents, selectAllReviewerNames, selectableAgentNames } from "../source/agents.mts"
import type { Agent, AgentReader, PromptAgents } from "../source/agents.mts"
import { selectAgentNamesFromLabels } from "../source/labels.mts"
import { BUILTIN_AGENTS_DIRECTORY } from "../source/paths.mts"

const workspaceDirectory = "/workspace"

function mockReader(agentsByDirectory: Map<string, Agent[]>): AgentReader {
	return (directory) => Promise.resolve(agentsByDirectory.get(directory) ?? [])
}

describe("getAgents", () => {
	it("returns the agents of both prompt directories", async () => {
		const readAgents = mockReader(new Map([
			[`${workspaceDirectory}/.ci-agents`, [{ name: "Security", prompt: "Security prompt" }]],
			[BUILTIN_AGENTS_DIRECTORY, [{ name: "Default", prompt: "Default prompt" }]],
		]))

		const promptAgents = await createGetAgents(readAgents, workspaceDirectory)()

		expect(promptAgents).toEqual({
			userAgents: [{ name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})
	})

	it("reads each prompt directory exactly once", async () => {
		// The selection, the coverage claim, and the aggregator are all derived from this one read, so no second read can describe a different directory state than the run used.
		const readDirectories: string[] = []
		const readAgents: AgentReader = async (directory) => {
			readDirectories.push(directory)
			return []
		}

		await createGetAgents(readAgents, workspaceDirectory)()

		expect(readDirectories).toEqual([`${workspaceDirectory}/.ci-agents`, BUILTIN_AGENTS_DIRECTORY])
	})
})

describe("resolveAgents", () => {
	it("returns Default when 'run all agents' and no user agents exist", () => {
		const result = resolveAgents("run all agents", {
			userAgents: [],
			builtinAgents: [{ name: "Default", prompt: "Default agent prompt" }, { name: "Aggregator", prompt: "Aggregator prompt" }],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.name).toBe("Default")
	})

	it("returns all user agents when 'run all agents' and user agents exist", () => {
		const result = resolveAgents("run all agents", {
			userAgents: [{ name: "SecurityAgent", prompt: "Security prompt" }, { name: "StyleAgent", prompt: "Style prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})

		expect(result).toHaveLength(2)
		expect(result.map((a: Agent) => a.name)).toEqual(["SecurityAgent", "StyleAgent"])
	})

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

	it("filters out Aggregator from user agents when 'run all agents'", () => {
		const result = resolveAgents("run all agents", {
			userAgents: [{ name: "Aggregator", prompt: "User aggregator" }, { name: "SecurityAgent", prompt: "Security prompt" }],
			builtinAgents: [],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.name).toBe("SecurityAgent")
	})

	it("filters out Aggregator from builtin agents when 'run all agents'", () => {
		const result = resolveAgents("run all agents", {
			userAgents: [],
			builtinAgents: [{ name: "Aggregator", prompt: "Builtin aggregator" }, { name: "Default", prompt: "Default prompt" }],
		})

		expect(result).toHaveLength(1)
		expect(result[0]!.name).toBe("Default")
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

	it("escapes a prompt file name that would forge a line in the duplicate message", () => {
		// A prompt file name on the base branch can carry a newline, and this message reaches the Actions log.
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

	it("throws when 'run all agents' meets two prompt files that differ only by case", () => {
		expect(() => resolveAgents("run all agents", {
			userAgents: [{ name: "Security", prompt: "Security prompt" }, { name: "security", prompt: "Lowercase prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		})).toThrow('Duplicate agent prompt file names: "Security" and "security"')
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
		// The selector is the production label selector, because the order this pins is only observable through the error the two checks compete to raise.
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Security", prompt: "Security prompt" }, { name: "security", prompt: "Lowercase prompt" }],
			builtinAgents: [],
		}
		const resolveSelection = () => resolveAgents(selectAgentNamesFromLabels(["Reviewer - Nope"], selectableAgentNames(promptAgents)), promptAgents)

		expect(resolveSelection).toThrow('Duplicate agent prompt file names: "Security" and "security"')
		expect(resolveSelection).not.toThrow("Invalid selector label")
	})
})

describe("deriveReviewerCoverage", () => {
	it("claims a full run when 'run all agents' resolves every repository prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const agents = resolveAgents("run all agents", promptAgents)

		expect(agents.map((agent: Agent) => agent.name)).toEqual(["Bug Hunter", "Security"])
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "full", reviewerCount: 2 })
	})

	it("claims a full run of the built-in Default when the repository ships no prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }, { name: "Aggregator", prompt: "Aggregator prompt" }],
		}
		const agents = resolveAgents("run all agents", promptAgents)

		expect(agents.map((agent: Agent) => agent.name)).toEqual(["Default"])
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "full", reviewerCount: 1 })
	})

	it("claims a full run when an explicit selection names every repository prompt", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const agents = resolveAgents(["Bug Hunter", "Security"], promptAgents)

		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "full", reviewerCount: 2 })
	})

	it("claims a full run of every reviewer that ran when a selection also adds the built-in Default", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const agents = resolveAgents(["Bug Hunter", "Security", "Default"], promptAgents)

		// The reference set is the two repository prompts, and the run covered both and added one, so the count is three rather than two.
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "full", reviewerCount: 3 })
	})

	it("claims a partial run with every reviewer that ran, in selection order, against the reviewers the pull request could run", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }, { name: "Architect", prompt: "Architect prompt" }],
			builtinAgents: [],
		}
		const agents = resolveAgents(["Security", "Architect"], promptAgents)

		// The listed names follow the selection rather than the directory, because they are the reviewers the run selected, in the order the selection named them.
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "partial", ranReviewerNames: ["Security", "Architect"], possibleReviewerCount: 3 })
	})

	it("claims a partial run when a selection names only a built-in reviewer", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const agents = resolveAgents(["Default"], promptAgents)

		// The denominator counts every reviewer the pull request could run, so a reviewer no bare run uses is measured against the two reference reviewers plus itself.
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "partial", ranReviewerNames: ["Default"], possibleReviewerCount: 3 })
	})

	it("claims a partial total above the number of reviewers that ran, whatever the selection", () => {
		// The total is every reviewer the pull request could run, so a partial claim whose total equalled its count would state complete coverage on the warning that denies it.
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Bug Hunter", prompt: "Bug hunter prompt" }, { name: "Security", prompt: "Security prompt" }],
			builtinAgents: [{ name: "Default", prompt: "Default prompt" }],
		}
		const selections: readonly (readonly string[])[] = [[], ["Security"], ["Default"], ["Security", "Default"]]

		for (const selection of selections) {
			const agents = resolveAgents(selection, promptAgents)
			const coverage = deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))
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
		const agents = resolveAgents([], promptAgents)

		expect(agents).toEqual([])
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "partial", ranReviewerNames: [], possibleReviewerCount: 1 })
	})

	it("claims a full run for a selection spelled in a different case", () => {
		const promptAgents: PromptAgents = {
			userAgents: [{ name: "Security", prompt: "Security prompt" }],
			builtinAgents: [],
		}
		const agents = resolveAgents(["security"], promptAgents)

		expect(agents.map((agent: Agent) => agent.name)).toEqual(["Security"])
		expect(deriveReviewerCoverage(agents, selectAllReviewerNames(promptAgents.userAgents))).toEqual({ kind: "full", reviewerCount: 1 })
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
