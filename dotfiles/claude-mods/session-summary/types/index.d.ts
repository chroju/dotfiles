export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { id?: string; text: string; status: StepStatus }
export type Checks = { pass: number; fail: number; pending: number }
export type PrState = 'open' | 'draft' | 'merged' | 'closed'
export type Review = 'approved' | 'changes_requested' | 'review_required'
export type Pr = {
  url: string
  repo: string
  number: number
  title?: string
  state: PrState
  review?: Review
  checks: Checks
  additions?: number
  deletions?: number
  // The names of the checks that failed
  failed?: string[]
  hasConflict?: boolean
  // Review threads nobody resolved yet
  threads?: number
}
export type Issue = {
  url: string
  repo: string
  number: number
  title?: string
  state?: 'open' | 'closed'
  // A bare `#12` in a prompt: listed once gh says it is an issue
  isGuess?: boolean
}
// `turnId` is the turn that was running when the prompt was typed, if any
export type Prompt = { at: number; text: string; turnId?: string }
// One line of the progress. `turn` counts the session's turns; `row` is the
// transcript row a press scrolls to
export type Note = { text: string; turn: number; row?: string }
// What the person picked in a question dialog
export type Decision = { header: string; answer: string; row?: string }
// What the last turn left for the person to answer
export type Waiting = { text: string; options: string[] }
// The folder the session works in, and where it lives on GitHub
export type Repo = { name: string; slug?: string; branch?: string }
export type Summary = {
  goal: string
  // False while the goal is still the first prompt as typed
  isGoalSummarized: boolean
  progress: Note[]
  // Kept for the summarizer to read; the pane does not draw them
  steps: Step[]
  prs: Pr[]
  // PRs the app tied to the session that were opened before it began
  rejected: string[]
  issues: Issue[]
  decisions: Decision[]
  waiting?: Waiting
  // A question dialog that is open now
  question?: string
  repo?: Repo
  // Prompts the summarizer has not read yet
  prompts: Prompt[]
  // Prompts it has read, oldest first: the first one and the newest
  history: string[]
  turns: number
  // The turns' own durations, summed
  workedMs: number
  costUsd?: number
  startedAt?: number
  updatedAt?: number
  isWorking: boolean
  isSummarizing: boolean
  // Why the last summary was not written, shown beside the progress heading
  failure?: string
  // Why the last press did not scroll the conversation
  notice?: string
  // The person closed the pane: a reload does not open it again
  isClosed: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'session-summary': { summary: Shaped<Summary> }
  }
}
