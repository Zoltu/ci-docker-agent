// An agent selection is either the agent names a run was narrowed to, or the "run all agents" sentinel that stands for the default reviewer set.
export type AgentNames = readonly string[] | "run all agents"
