export function getWorkspaceDirectory(environment: Record<string, string | undefined>): string {
	return environment.GITHUB_WORKSPACE ?? "/workspace"
}

// A directory name inside a repository rather than an absolute path, so unlike the location constants below it is joined onto the workspace instead of being used on its own.
export const USER_AGENTS_DIRECTORY_NAME = ".ci-agents" as const

// Must stay in sync with Dockerfile COPY destination for agents/
export const BUILTIN_AGENTS_DIRECTORY = "/ci-agent/agents"

// Must stay in sync with Dockerfile VOLUME
export const DEBUG_DIRECTORY = "/debug"
